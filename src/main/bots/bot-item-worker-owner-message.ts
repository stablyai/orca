// The owner may answer a Needs you item in the worker started for it instead of on the item. What they
// type there goes on the item as Orca's comment, mailed to the item's chat, so the bot records the answer.
import { BOT_ITEM_LIMITS, botItemEventId } from '../../shared/bots/bot-items'
import { fenceQuotedText } from '../../shared/quoted-text-fence'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { botMessageTypist } from './bot-typed-in-orca'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'
import type { BotItemsRemote } from './bot-items-ops'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { dispatchItemUid, lineageAncestors } from './bot-item-dispatch-facts'
import { chatWorkerLatestDispatchId } from './bot-chat-worker-dispatch'

/** Orca's comment carrying what the owner told an item's worker while the item waited on them. */
export const BOT_ITEM_OWNER_TOLD_WORKER_WHY = 'owner_told_worker'

/** What the owner told an item's worker while the item waited on them. */
export function isOwnerToldWorker(event: BotItemEventRecord): boolean {
  return (
    event.kind === 'commented' &&
    event.actor.kind === 'orca' &&
    event.actor.why === BOT_ITEM_OWNER_TOLD_WORKER_WHY
  )
}

/** The item mail's line for it: their words, fenced, and how to record them as the answer. */
export function ownerToldWorkerMailLine(n: number, event: BotItemEventRecord): string {
  const said = fenceQuotedText(typeof event.data.text === 'string' ? event.data.text : '')
  const record = `orca bot item set ${n} --expected-version <Version from show> --status in-progress --comment 'You said to the worker: <their answer>'`
  return `- Item ${n} is in Needs you, and your owner wrote this to its worker instead of answering on the item (event ${botItemEventId(event.id)}):\n${said}\n  If it answers what the item waits on, read it with \`orca bot item show ${n}\` and record it: \`${record}\`. Keep Needs you if it doesn't.`
}

type Store = Pick<BotItemsRemote, 'itemsLinking' | 'get' | 'orcaComment'>

type Message = Pick<AgentJournalMessageItem, 'blocks' | 'typedBy' | 'from'>

/** What the owner typed themselves: not mail from an agent, nor a teammate on a shared device. */
function ownerTypedText(message: Message): string | null {
  if (message.from || botMessageTypist(null, message.typedBy) !== 'owner') {
    return null
  }
  const text = message.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim()
  return text ? sliceAtCodeUnitLimit(text, BOT_ITEM_LIMITS.text) : null
}

/** Items these Dispatches work for that wait in Needs you (`waiting`) get the owner's words, once
 *  per Needs you wait; `noted` are the ones that did. One item's failed write holds back no other. */
export async function noteOwnerMessageToItemWorker(
  store: Store,
  dispatchIds: readonly string[],
  message: Message,
  now = Date.now()
): Promise<{ waiting: BotItemRecord[]; noted: BotItemRecord[] }> {
  const text = dispatchIds.length > 0 ? ownerTypedText(message) : null
  if (!text) {
    return { waiting: [], noted: [] }
  }
  const uids = await store.itemsLinking('dispatch', dispatchIds)
  const items = await Promise.all(uids.map((uid) => store.get(uid)))
  const waiting = items.filter((item): item is BotItemRecord => item?.status === 'needs_you')
  const noted: BotItemRecord[] = []
  for (const item of waiting) {
    try {
      const options = { wake: true, oncePerWait: item.lastEventId }
      if (await store.orcaComment(item.uid, text, BOT_ITEM_OWNER_TOLD_WORKER_WHY, now, options)) {
        // Read again: the write may have landed after a move to another bot, whose list re-reads.
        // A failed read keeps the earlier record, so a committed line is still published.
        noted.push((await store.get(item.uid).catch(() => null)) ?? item)
      }
    } catch (error) {
      console.warn('[bots] noting an owner message on an item failed', item.uid, error)
    }
  }
  return { waiting, noted }
}

type ItemsHost = {
  existingStore: () => Promise<Store | null>
  changed: (items: readonly BotItemRecord[]) => void
  sendOwedMail: () => Promise<void>
}

/** A person's message started a turn in `sessionId`: when that chat is (or was) the worker of an item
 *  waiting in Needs you, the item's chat hears it. Never fails the send it rides on. */
export async function ownerMessagedItemWorker(
  items: ItemsHost,
  orchestrationDb: () => OrchestrationDb,
  sessionId: string,
  message: Message
): Promise<void> {
  try {
    const db = orchestrationDb()
    const dispatchId = chatWorkerLatestDispatchId(db, sessionId)
    const store = dispatchId ? await items.existingStore() : null
    if (!dispatchId || !store) {
      return
    }
    const started = dispatchItemUid(db, dispatchId)
    const linking: Store['itemsLinking'] = async (...args) => {
      const linked = await store.itemsLinking(...args)
      return started && !linked.includes(started) ? [...linked, started] : linked
    }
    const { waiting, noted } = await noteOwnerMessageToItemWorker(
      {
        itemsLinking: linking,
        get: (uid) => store.get(uid),
        orcaComment: (...args) => store.orcaComment(...args)
      },
      lineageAncestors(db, dispatchId),
      message
    )
    if (noted.length > 0) {
      items.changed(noted)
    }
    // Also sends what an earlier attempt left owed, though this wait was already noted.
    if (waiting.length > 0) {
      await items.sendOwedMail()
    }
  } catch (error) {
    console.warn('[bots] noting an owner message to an item worker failed', error)
  }
}
