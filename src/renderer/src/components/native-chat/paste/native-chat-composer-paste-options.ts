import type { CapturedNativeChatDrop } from '../attachments/intake/native-chat-pane-file-drop'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatAttachmentOwner } from '@/store/native-chat/attachments/native-chat-attachment-owner'
import type {
  NativeChatPendingAttachmentChips,
  NativeChatReservedAttachment
} from '../attachments/intake/native-chat-session-attachment-drop'

export type UseNativeChatComposerPasteArgs = {
  targetKey?: string
  attachmentScopeKey?: string
  agent?: AgentType
  /** When false, pasted images settle as text `@path` references instead of image chips. */
  acceptsImages?: boolean
  /** Re-read after awaits so a mid-paste disable guards the composer. */
  disabled: boolean
  caret: number
  /** Resolve at paste time so remote images save where the agent can read them. */
  resolveAttachmentOwner: () => NativeChatAttachmentOwner
  /** Files a file manager copied attach through the composer's drop route. */
  attachCopiedFiles: (paths: string[], options?: { focus?: boolean }) => void
  captureExternalPaths?: () => CapturedNativeChatDrop
  /** Capture reserved-chip ownership before clipboard awaits so file resolution survives composer unmount. */
  captureCopiedFiles: (options?: {
    focus?: boolean
  }) => (reserved: NativeChatReservedAttachment[]) => Promise<void>
  /** `serverOwned`: an image the paste saved on the remote target's own server, not a client file. */
  beginPendingImageAttachment: NativeChatPendingAttachmentChips['begin']
  resolvePendingImageAttachment: NativeChatPendingAttachmentChips['resolve']
  /** Supplies a pending chip's thumbnail. */
  revealPendingImageAttachment?: (id: string, previewUrl?: string) => void
  dropPendingImageAttachment: (id: string) => void
  insertTypedText: (text: string) => boolean
  setCaret: (caret: number) => void
  setNotice: (notice: string | null, errorText?: string) => void
}
