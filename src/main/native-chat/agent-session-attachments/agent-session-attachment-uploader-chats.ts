import {
  sanitizeAgentSessionAttachmentName,
  type AgentSessionAttachmentUploadCommitResult,
  type AgentSessionAttachmentUploadStartResult
} from '../../../shared/agent-session/agent-session-attachments'
import type { InFlightUpload, UploadRequest } from './agent-session-attachment-in-flight-upload'

type Uploader = {
  sessionId: string
  paste?: {
    callerKey: string
    pasteId: string
    expiresAt: number
    committed: AgentSessionAttachmentUploadCommitResult
  }
}

// Uploads whose chat is remembered until a message claims them; the oldest go first past this.
const UPLOADED_FOR_KEPT = 256

/** The chat each upload this launch was made for, newest kept. */
export class AttachmentUploaderChats {
  private readonly byUpload = new Map<string, Uploader>()

  constructor(private readonly replayMs: number) {}

  remember(
    uploadId: string,
    upload: InFlightUpload,
    committed: AgentSessionAttachmentUploadCommitResult
  ): void {
    const { sessionId, pasteId, callerKey } = upload
    if (sessionId === null) {
      return
    }
    this.byUpload.set(uploadId, {
      sessionId,
      paste: pasteId
        ? { callerKey, pasteId, expiresAt: Date.now() + this.replayMs, committed }
        : undefined
    })
    for (const oldest of this.byUpload.keys()) {
      if (this.byUpload.size <= UPLOADED_FOR_KEPT) {
        break
      }
      this.byUpload.delete(oldest)
    }
  }

  /** A lost commit reply must not leave the phone with two copies of the same pick. */
  replay(args: UploadRequest): AgentSessionAttachmentUploadStartResult | undefined {
    const now = Date.now()
    for (const [uploadId, { sessionId, paste }] of this.byUpload) {
      if (
        paste &&
        sessionId === args.sessionId &&
        paste.callerKey === args.callerKey &&
        paste.pasteId === args.pasteId &&
        paste.expiresAt > now
      ) {
        const { committed } = paste
        if (
          committed.name !== sanitizeAgentSessionAttachmentName(args.name) ||
          committed.byteLength !== args.byteLength
        ) {
          throw new Error('The attachment changed during upload')
        }
        return { uploadId, committed }
      }
    }
    return undefined
  }

  chatOf(uploadId: string): string | undefined {
    return this.byUpload.get(uploadId)?.sessionId
  }
}
