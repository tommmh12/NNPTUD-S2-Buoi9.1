const express = require("express");
const router = express.Router();
const mongoose = require("mongoose");
const Message = require("../schemas/messages");
const User = require("../schemas/users");
const authHandler = require("../utils/authHandler");
const uploadHandler = require("../utils/uploadHandler");

// ============================================================
// GET /
// Lấy tin nhắn CUỐI CÙNG của mỗi cuộc hội thoại mà
// user hiện tại tham gia (gửi hoặc nhận)
// ============================================================
router.get("/", authHandler.checkLogin, async (req, res) => {
    try {
        const currentUserId = new mongoose.Types.ObjectId(req.userId);

        const lastMessages = await Message.aggregate([
            // Bước 1: Lọc các tin nhắn liên quan đến user hiện tại
            {
                $match: {
                    $or: [{ from: currentUserId }, { to: currentUserId }],
                },
            },
            // Bước 2: Sort mới nhất trước
            { $sort: { createdAt: -1 } },
            // Bước 3: Tạo trường "partner" = user kia trong cuộc hội thoại
            {
                $addFields: {
                    partner: {
                        $cond: {
                            if: { $eq: ["$from", currentUserId] },
                            then: "$to",
                            else: "$from",
                        },
                    },
                },
            },
            // Bước 4: Nhóm theo partner (loại trừ nhắn tin cho chính mình)
            //         $first lấy message mới nhất (vì đã sort desc)
            {
                $group: {
                    _id: "$partner",
                    lastMessage: { $first: "$$ROOT" },
                },
            },
            // Bỏ những nhóm mà partner = chính mình
            { $match: { _id: { $ne: currentUserId } } },
            // Bước 5: Khôi phục document
            { $replaceRoot: { newRoot: "$lastMessage" } },
            // Bước 6: Lookup thông tin người gửi
            {
                $lookup: {
                    from: "users",
                    localField: "from",
                    foreignField: "_id",
                    as: "from",
                    pipeline: [{ $project: { username: 1, fullName: 1, avatarUrl: 1 } }],
                },
            },
            // Bước 7: Lookup thông tin người nhận
            {
                $lookup: {
                    from: "users",
                    localField: "to",
                    foreignField: "_id",
                    as: "to",
                    pipeline: [{ $project: { username: 1, fullName: 1, avatarUrl: 1 } }],
                },
            },
            // preserveNullAndEmptyArrays: true → giữ lại nếu user bị xóa khỏi DB
            { $unwind: { path: "$from", preserveNullAndEmptyArrays: true } },
            { $unwind: { path: "$to", preserveNullAndEmptyArrays: true } },
            { $sort: { createdAt: -1 } },
        ]);

        res.json({
            success: true,
            data: lastMessages,
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

// ============================================================
// GET /:userID
// Lấy toàn bộ tin nhắn giữa user hiện tại và userID
// (from: tôi → to: userID) HOẶC (from: userID → to: tôi)
// ============================================================
router.get("/:userID", authHandler.checkLogin, async (req, res) => {
    try {
        const currentUserId = req.userId;
        const { userID } = req.params;

        if (!mongoose.Types.ObjectId.isValid(userID)) {
            return res.status(400).json({ success: false, message: "userID không hợp lệ" });
        }

        const messages = await Message.find({
            $or: [
                { from: currentUserId, to: userID },
                { from: userID, to: currentUserId },
            ],
        })
            .populate("from", "username fullName avatarUrl")
            .populate("to", "username fullName avatarUrl")
            .sort({ createdAt: 1 });

        res.json({ success: true, data: messages });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

// ============================================================
// POST /
// Gửi tin nhắn đến userID
// Body (multipart/form-data):
//   - to      : String  — ObjectId người nhận (bắt buộc)
//   - content : String  — Nội dung text (khi không có file)
//   - file    : File    — File đính kèm (khi gửi file)
// ============================================================
router.post(
    "/",
    authHandler.checkLogin,
    uploadHandler.uploadFile.single("file"),
    async (req, res) => {
        try {
            const currentUserId = req.userId;
            const { to, content } = req.body;

            // ── Kiểm tra trường "to" ────────────────────────────────
            if (!to) {
                return res.status(400).json({ success: false, message: "Thiếu trường 'to' (userID người nhận)" });
            }

            if (!mongoose.Types.ObjectId.isValid(to)) {
                return res.status(400).json({ success: false, message: "'to' không đúng định dạng ObjectId" });
            }

            // ── Chặn nhắn tin cho chính mình ───────────────────────
            if (to === currentUserId.toString()) {
                return res.status(400).json({ success: false, message: "Không thể tự gửi tin nhắn cho chính mình" });
            }

            // ── Kiểm tra người nhận có tồn tại trong DB không ──────
            const receiver = await User.findOne({ _id: to, isDeleted: false });
            if (!receiver) {
                return res.status(404).json({ success: false, message: "Người nhận không tồn tại" });
            }

            // ── Xây dựng contentMessage ─────────────────────────────
            let contentMessage;

            if (req.file) {
                // Có file upload → type = "file", content = URL trỏ đến file
                const fileUrl = `${req.protocol}://${req.get("host")}/uploads/${req.file.filename}`;
                contentMessage = { type: "file", content: fileUrl };
            } else if (content) {
                const trimmed = content.trim();
                if (trimmed.length === 0) {
                    return res.status(400).json({ success: false, message: "Nội dung tin nhắn không được để trống" });
                }
                contentMessage = { type: "text", content: trimmed };
            } else {
                return res.status(400).json({ success: false, message: "Phải có nội dung text hoặc file đính kèm" });
            }

            // ── Lưu tin nhắn ───────────────────────────────────────
            const newMessage = new Message({
                from: currentUserId,
                to,
                contentMessage,
            });

            await newMessage.save();
            await newMessage.populate("from", "username fullName avatarUrl");
            await newMessage.populate("to", "username fullName avatarUrl");

            res.status(201).json({
                success: true,
                message: "Gửi tin nhắn thành công",
                data: newMessage,
            });
        } catch (error) {
            res.status(500).json({ success: false, message: error.message });
        }
    }
);

module.exports = router;
