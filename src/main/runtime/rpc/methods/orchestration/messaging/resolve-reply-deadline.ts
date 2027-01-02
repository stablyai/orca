import type { RpcContext } from '../../../core'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { retireReplyNotice } from '../../../../orchestration/mailbox/notifications/reply-deadline-notice'

export function resolveReplyDeadline(
  { id }: { id: string },
  { runtime, orchestrationCaller, recordMutationReceipt }: RpcContext
): { messageId: string; resolved: true } {
  const caller = sessionCallerOf(orchestrationCaller)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const receipt = { messageId: id, resolved: true } as const
  const withdrawn = db.messages.commitMessageMutation(() => {
    // Use the bound chat address (stable through /clear), never a caller-supplied --from.
    if (!caller || db.inbox.getMessageById(id)?.from_handle !== caller.address) {
      throw new OrchestrationError(
        'forbidden',
        'Only the chat that sent this request can resolve it.',
        { effectsApplied: false }
      )
    }
    const deadline = db.messages.resolveReplyDeadline(id)
    if (!deadline) {
      throw new OrchestrationError(
        'invalid_argument',
        'Use the original message ID of a send with --deadline.',
        { effectsApplied: false }
      )
    }
    const mailbox = retireReplyNotice(db, deadline.notice_id)
    recordMutationReceipt?.(receipt)
    return mailbox
  })
  if (withdrawn) {
    runtime.parts.mail.withdrawStaleChatMail([withdrawn])
  }
  return receipt
}
