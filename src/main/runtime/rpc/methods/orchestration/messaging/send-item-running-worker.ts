// `send --to dispatch:<id> --item <n>` to a worker that is still working: no follow-up starts, the mail
// is delivered as for any busy worker, and the item's Activity records that it was sent.
import { BOT_ITEM_LIMITS } from '../../../../../../shared/bots/bot-items'
import { sliceAtCodeUnitLimit } from '../../../../../../shared/text/surrogate-safe-text-slice'
import { dispatchItemUid, lineageAncestors } from '../../../../../bots/bot-item-dispatch-facts'
import type { BotItemRecord } from '../../../../../bots/bot-items-schema'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { resolveItem } from '../../bots-items-write-support'

/** The item a working worker may be sent mail for: one it was started for or linked to, itself or by a
 *  step of its follow-up chain. Anything else is refused before sending, since a send never links. */
export async function resolveItemOfRunningWorker(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  forItem: string
): Promise<BotItemRecord> {
  const store = runtime.botItems.store()
  const item = await resolveItem(store, forItem)
  // The whole chain: a link on its first step still counts after any number of follow-ups.
  const chain = lineageAncestors(db, dispatchId, Number.POSITIVE_INFINITY)
  const linked =
    chain.some((id) => dispatchItemUid(db, id) === item.uid) ||
    (await store.itemsLinking('dispatch', chain)).includes(item.uid)
  if (!linked) {
    throw new OrchestrationError(
      'invalid_argument',
      `Dispatch ${dispatchId} is not linked to item ${item.number}, so a send can't name it. Link it first with \`orca bot item link ${item.number} dispatch:${dispatchId}\`, or send without --item. Nothing was sent.`,
      { effectsApplied: false }
    )
  }
  return item
}

/** Orca's line on the item once the mail is sent. The mail is already delivered, so a failure here
 *  only loses the history line and never fails the send. */
export async function noteSendOnItem(
  runtime: OrcaRuntimeService,
  item: BotItemRecord | undefined,
  dispatchId: string | undefined,
  mail: { type?: string; subject: string; body?: string }
): Promise<void> {
  if (!item || !dispatchId) {
    return
  }
  const body = mail.body?.trim()
  const text = sliceAtCodeUnitLimit(
    `Sent to worker dispatch:${dispatchId} (${mail.type ?? 'status'}): ${mail.subject}${body ? `\n\n${body}` : ''}`,
    BOT_ITEM_LIMITS.text
  )
  try {
    const store = runtime.botItems.store()
    await store.orcaComment(item.uid, text, 'worker-send')
    const record = await store.get(item.uid)
    if (record) {
      runtime.botItems.changed([record])
    }
  } catch {
    // The history line is best effort.
  }
}
