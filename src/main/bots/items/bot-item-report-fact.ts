// The open item a finished worker's report was started for, read from the item store when the report
// is shown. Guidance only: any failure or a slow read shows the report without it.
import {
  type AgentMessageSource,
  orchestrationMailNotice
} from '#shared/agent-session/journal/agent-session-message-source'
import { parseBotItemMailEventIds, parseBotItemMailUids } from '#shared/bots/items/bot-item-owner'
import { isOpenBotItemStatus, parseBotItemEventId } from '#shared/bots/items/bot-items'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { StructuredMailReportItem } from '../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { currentCompletionReportDispatchId } from '../../runtime/orchestration/workers/reports/report-follow-up-action'
import { dispatchItemUid } from './bot-item-dispatch-facts'
import type { BotItemsRemote } from './bot-items-ops'

const REPORT_ITEM_READ_TIMEOUT_MS = 2_000

/** Reads, from `items`' store, the open item a finished worker's report was started for, and where
 *  that item's work started. */
export function botItemOfReport(items: { store(): BotItemsRemote }): StructuredMailReportItem {
  return async (db, message) => {
    const dispatchId = currentCompletionReportDispatchId(db, message)
    const uid = dispatchId ? dispatchItemUid(db, dispatchId) : null
    if (!uid) {
      return null
    }
    // One store call, so nothing is left queued once the report has gone out without it.
    const fact = await withTimeout(
      (async () => items.store().reportFact(uid))(),
      REPORT_ITEM_READ_TIMEOUT_MS,
      null
    )
    if (!fact || !isOpenBotItemStatus(fact.item.status)) {
      return null
    }
    const { item, startedIn } = fact
    return {
      number: item.number,
      title: item.title,
      status: item.status,
      doneMeans: item.doneMeans,
      ...(startedIn ? { startedIn } : {})
    }
  }
}

/** The uids of the items a message's mail is about: those a finished worker was started for, and
 *  changed ones unless `reportsOnly`. */
export function mailItemUids(
  db: OrchestrationDb,
  from: AgentMessageSource | undefined,
  reportsOnly = false
): string[] {
  return (orchestrationMailNotice(from)?.messages ?? []).flatMap(({ messageId }) => {
    const mail = db.inbox.getMessageById(messageId)
    const reported = mail && currentCompletionReportDispatchId(db, mail)
    if (reported) {
      return dispatchItemUid(db, reported) ?? []
    }
    return reportsOnly ? [] : parseBotItemMailUids(mail?.payload)
  })
}

/** The item changes a message's mail tells of. */
export const mailedItemEvents = (
  db: OrchestrationDb,
  from: AgentMessageSource | undefined
): number[] =>
  (orchestrationMailNotice(from)?.messages ?? []).flatMap(({ messageId }) =>
    parseBotItemMailEventIds(db.inbox.getMessageById(messageId)?.payload).flatMap(
      (id) => parseBotItemEventId(id) ?? []
    )
  )

/** Of `items`, those whose mail gets the chat to act on them: `from`'s, which this turn has, and a
 *  linked worker's report or question the chat has yet to read. */
export async function itemUidsInMail(
  db: OrchestrationDb,
  from: AgentMessageSource | undefined,
  items: readonly { uid: string; workers: readonly string[] }[]
): Promise<string[]> {
  const dispatchIds = items.flatMap(({ workers }) => workers)
  const unread = new Set(
    dispatchIds.length
      ? await orchestrationReader().read(db, 'unreadReportDispatches', { dispatchIds })
      : []
  )
  return [
    ...mailItemUids(db, from),
    ...items.flatMap(({ uid, workers }) => (workers.some((id) => unread.has(id)) ? [uid] : []))
  ]
}
