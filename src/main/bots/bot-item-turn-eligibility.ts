// Eligibility for item-scoped work turns: Orca-authored owner item comments and worker reports
// (worker_done, escalation) whose Dispatch has a trusted item origin. Everything else stays put.
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { readMessageSenderDispatch } from '../runtime/orchestration/db/messages/message-sender-dispatch'
import { currentCompletionReportDispatchId } from '../runtime/orchestration/workers/reports/report-follow-up-action'
import { dispatchItemUid } from './bot-item-dispatch-facts'

export type ItemTurnMailReason = 'item-comment' | 'worker-report'

export type EligibleItemTurnMail = {
  itemUid: string
  reason: ItemTurnMailReason
  /** Owning bot id when Orca item mail recorded it; null for worker reports (checked against item record). */
  ownerBotId: string | null
}

/** Synchronous check used during batch folding so a routable message is never folded into a Home card. */
export function mayRouteItemTurnMessage(db: OrchestrationDb, message: MessageRow): boolean {
  return classifyItemTurnMail(db, message) !== null
}

/** Classifies a single orchestration message for item-scoped work turn routing; null means stay on default route. */
export function classifyItemTurnMail(
  db: OrchestrationDb,
  message: MessageRow
): EligibleItemTurnMail | null {
  // Pointer-only fallback after an in-doubt whole send stays on the original route.
  if (message.whole_offer_operation_id != null) {
    return null
  }
  if (message.from_handle === BOT_ITEM_MAIL_SENDER && message.orca_authored === 'item-mail') {
    return classifyOrcaItemMail(message)
  }
  if (message.type === 'worker_done' || message.type === 'escalation') {
    return classifyWorkerReport(db, message)
  }
  return null
}

function classifyOrcaItemMail(message: MessageRow): EligibleItemTurnMail | null {
  if (!message.payload) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(message.payload)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null
  }
  const payload = parsed as Record<string, unknown>
  // Conversation-bound ask answers stay on their bound conversation route.
  if (typeof payload.askedInConversation === 'string' && payload.askedInConversation.length > 0) {
    return null
  }
  if (!Array.isArray(payload.botItems) || payload.botItems.length === 0) {
    return null
  }
  const uids = new Set<string>()
  let hasComment = false
  for (const entry of payload.botItems) {
    if (typeof entry !== 'object' || entry === null) {
      return null
    }
    const row = entry as Record<string, unknown>
    if (typeof row.uid !== 'string' || row.uid.length === 0) {
      return null
    }
    uids.add(row.uid)
    if (row.kind === 'commented') {
      hasComment = true
    }
  }
  if (uids.size !== 1 || !hasComment) {
    return null
  }
  const itemUid = [...uids][0]!
  const owner =
    typeof payload.itemOwner === 'object' &&
    payload.itemOwner !== null &&
    typeof (payload.itemOwner as Record<string, unknown>).botId === 'string'
      ? ((payload.itemOwner as Record<string, unknown>).botId as string)
      : null
  return { itemUid, reason: 'item-comment', ownerBotId: owner }
}

function classifyWorkerReport(
  db: OrchestrationDb,
  message: MessageRow
): EligibleItemTurnMail | null {
  const dispatchId =
    message.type === 'worker_done'
      ? (currentCompletionReportDispatchId(db, message) ??
        readMessageSenderDispatch(db, message.id)?.dispatchId ??
        null)
      : (readMessageSenderDispatch(db, message.id)?.dispatchId ?? null)
  if (!dispatchId) {
    return null
  }
  const itemUid = dispatchItemUid(db, dispatchId)
  if (!itemUid) {
    return null
  }
  return { itemUid, reason: 'worker-report', ownerBotId: null }
}
