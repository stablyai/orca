import type { ChatApproval } from '../../../../../../src/shared/native-chat/input/native-chat-interactive-prompt'

export type MobileChatPermission = ChatApproval & {
  /** Structured prompt identity, present only when the host can cancel it exactly. */
  prompt?: { itemId: string; expectedRevision: number }
  /** The journal item's producing subagent; null for the session's own agent, absent when unknown. */
  subagentId?: string | null
  /** The decline option (its journal id) that also takes words typed for `agentLabel`. */
  declineWords?: { optionId: string; agentLabel: string }
}

/** The card's send lock: an accepted answer holds until the host retires the card, and a
 *  structured occurrence's lock follows it as the card moves between the chat and the drawer. */
export function permissionSendLock(permission: MobileChatPermission): {
  holdAccepted: true
  holdKey?: string
} {
  const { prompt } = permission
  return prompt
    ? { holdAccepted: true, holdKey: `${prompt.itemId}@${prompt.expectedRevision}` }
    : { holdAccepted: true }
}
