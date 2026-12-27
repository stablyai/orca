import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import type { BotItemReportFact } from '../../../../../shared/bots/items/bot-item-report-hint'
import type { StructuredMailCardAdmission } from './structured-mail-card-admission'

const REPORT_ITEM_READS_AT_ONCE = 8
/** One read's own timeout: a card never waits longer for guidance than one message's card did. */
const REPORT_ITEM_BUDGET_MS = 2_000

/** Each member's report item, a few reads at a time, within one budget for the whole card: guidance
 *  not read by then is left off, as for an item read that fails. */
export async function readReportItems<TWaiter extends OrchestrationMessageWaiter>(
  ctx: StructuredMailCardAdmission<TWaiter>,
  db: OrchestrationDb,
  members: readonly MessageRow[]
): Promise<(BotItemReportFact | null)[]> {
  const read = ctx.deps.reportItem
  const items: (BotItemReportFact | null)[] = members.map(() => null)
  if (!read) {
    return items
  }
  let next = 0
  let open = true
  const worker = async () => {
    while (open && next < members.length) {
      const at = next++
      items[at] = await read(db, members[at]!).catch(() => null)
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    Promise.all(
      Array.from({ length: Math.min(REPORT_ITEM_READS_AT_ONCE, members.length) }, worker)
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, REPORT_ITEM_BUDGET_MS)
      timer.unref?.()
    })
  ])
  clearTimeout(timer)
  open = false
  return [...items]
}

/** The same admission with each message's report item read once, however its batch splits. */
export function withItemReads<TWaiter extends OrchestrationMessageWaiter>(
  ctx: StructuredMailCardAdmission<TWaiter>
): StructuredMailCardAdmission<TWaiter> {
  const read = ctx.deps.reportItem
  if (!read) {
    return ctx
  }
  const items = new Map<string, Promise<BotItemReportFact | null>>()
  const reportItem = (db: OrchestrationDb, message: MessageRow) => {
    let item = items.get(message.id)
    if (!item) {
      item = read(db, message).catch(() => null)
      items.set(message.id, item)
    }
    return item
  }
  return { ...ctx, deps: { ...ctx.deps, reportItem } }
}

/** Start reading a batch's report items in order, a few at a time, without waiting: a card sends as
 *  soon as its first message's own read is done, folding only the messages already read. `stop`
 *  ends the reads not yet started, once the batch is done with them. */
export function startItemReads<TWaiter extends OrchestrationMessageWaiter>(
  base: StructuredMailCardAdmission<TWaiter>,
  db: OrchestrationDb,
  batch: readonly MessageRow[]
): {
  ctx: StructuredMailCardAdmission<TWaiter>
  ready: (messageId: string) => boolean
  /** These messages' reads, within one read's timeout. */
  settled: (messages: readonly MessageRow[]) => Promise<void>
  stop: () => void
} {
  const ctx = withItemReads(base)
  const read = ctx.deps.reportItem
  if (!read) {
    return { ctx, ready: () => true, settled: async () => {}, stop: () => {} }
  }
  const done = new Set<string>()
  // Resolved as the pool finishes each read; waiting on them starts nothing.
  const finished = new Map<string, () => void>()
  const signals = new Map(
    batch.map((message) => [
      message.id,
      new Promise<void>((resolve) => finished.set(message.id, resolve))
    ])
  )
  let next = 0
  let open = true
  const worker = async () => {
    while (open && next < batch.length) {
      const message = batch[next++]!
      await read(db, message)
      done.add(message.id)
      finished.get(message.id)?.()
    }
  }
  for (let at = 0; at < Math.min(REPORT_ITEM_READS_AT_ONCE, batch.length); at++) {
    void worker()
  }
  return {
    ctx,
    ready: (messageId) => done.has(messageId),
    settled: async (messages) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.all(messages.map((message) => signals.get(message.id) ?? Promise.resolve())),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, REPORT_ITEM_BUDGET_MS)
          timer.unref?.()
        })
      ])
      clearTimeout(timer)
    },
    stop: () => {
      open = false
    }
  }
}
