const mongoose = require("mongoose");

const messageSchema = new mongoose.Schema(
    {
        from: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "user",
            required: true,
        },
        to: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "user",
            required: true,
        },
        contentMessage: {
            type: {
                type: String,
                enum: ["file", "text"],
                required: true,
            },
            content: {
                type: String,
                required: true,
            },
        },
    },
    {
        timestamps: true,
    }
);

// ─── Compound Indexes ───────────────────────────────────────────────────────
// Tối ưu cho query lấy hội thoại giữa 2 người ($or from/to) + sort createdAt
messageSchema.index({ from: 1, to: 1, createdAt: -1 });
messageSchema.index({ to: 1, from: 1, createdAt: -1 });

module.exports = mongoose.model("message", messageSchema);
