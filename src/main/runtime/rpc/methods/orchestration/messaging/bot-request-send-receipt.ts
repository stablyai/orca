import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { BotRequestAdmission } from '../../../../orchestration/db/bot-requests/bot-request-store'
import { exposeMessage } from './mailbox-message-receipt'

export type BotRequestOutcome = { receipt: unknown; sent: boolean }

export function blockedBotRequestReceipt(
  db: OrchestrationDb,
  targetName: string,
  blocked: Exclude<BotRequestAdmission, { kind: 'sent' }>
): { sent: false; receipt: unknown } {
  const earlier = db.getMessageById(blocked.messageId)
  return {
    sent: false,
    receipt: {
      ...(earlier ? { message: exposeMessage(earlier) } : {}),
      duplicate: true,
      next: `${targetName} already has this request, so no second message was sent.`
    }
  }
}
