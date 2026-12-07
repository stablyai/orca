export const AGENT_SESSION_ATTACHMENT_STREAM_CAPABILITY =
  'agent-session.attachment-upload-stream.v1' as const
export const AGENT_SESSION_ATTACHMENT_STREAM_METHOD = 'agentSessionAttachment.uploadStream'
export const ATTACHMENT_STREAM_FRAME_BYTES = 256 * 1024
export const ATTACHMENT_STREAM_WINDOW_FRAMES = 8
export const ATTACHMENT_STREAM_WINDOW_BYTES =
  ATTACHMENT_STREAM_WINDOW_FRAMES * ATTACHMENT_STREAM_FRAME_BYTES
export const ATTACHMENT_STREAM_STALL_MS = 60_000

export type AttachmentUploadStreamEvent =
  | { type: 'start' }
  | { type: 'progress'; written: number }
  | { type: 'end' }
