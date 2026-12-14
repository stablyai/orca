// Streaming bounds memory; these caps bound unattended transfers until the UI offers progress and cancellation.
export const REMOTE_IMPORT_MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024
export const REMOTE_IMPORT_MAX_TOTAL_BYTES = 8 * 1024 * 1024 * 1024
export { formatByteCeiling } from '../../../shared/agent-session/agent-session-attachments'
