import type { ChatApproval } from '../../../../../../src/shared/native-chat/input/native-chat-interactive-prompt'

export type MobileChatPermission = ChatApproval & {
  /** Structured prompt identity, present only when the host can cancel it exactly. */
  prompt?: { itemId: string; expectedRevision: number }
  /** The decline option (its journal id) that also takes words typed for `agentLabel`. */
  declineWords?: { optionId: string; agentLabel: string }
}
