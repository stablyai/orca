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

type Store = Pick<BotItemsRemote, 'itemsLinking' | 'get' | 'events' | 'orcaComment'>

const EVENTS_PAGE = 200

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

/** Items these Dispatches work for that wait in Needs you get the owner's words, once per ask;
 *  returns the ones that did. */
export async function noteOwnerMessageToItemWorker(
  store: Store,
  dispatchIds: readonly string[],
  message: Message,
  now = Date.now()
): Promise<BotItemRecord[]> {
  const text = dispatchIds.length > 0 ? ownerTypedText(message) : null
  if (!text) {
    return []
  }
  const uids = await store.itemsLinking('dispatch', dispatchIds)
  const items = await Promise.all(uids.map((uid) => store.get(uid)))
  const waiting = items.filter((item): item is BotItemRecord => item?.status === 'needs_you')
  const noted: BotItemRecord[] = []
  for (const item of waiting) {
    if (!(await toldSinceAsked(store, item))) {
      await store.orcaComment(item.uid, text, BOT_ITEM_OWNER_TOLD_WORKER_WHY, now, true)
      noted.push(item)
    }
  }
  return noted
}

/** One wake per ask: the item's chat already heard from its worker since it went Needs you. */
async function toldSinceAsked(store: Store, item: BotItemRecord): Promise<boolean> {
  let after = item.questionEvent ?? 0
  for (;;) {
    const events = await store.events(item.uid, after, EVENTS_PAGE)
    if (events.some(isOwnerToldWorker)) {
      return true
    }
    const last = events.at(-1)
    if (!last || events.length < EVENTS_PAGE) {
      return false
    }
    after = last.id
  }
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
    const noted = await noteOwnerMessageToItemWorker(
      {
        itemsLinking: linking,
        get: (uid) => store.get(uid),
        events: (...args) => store.events(...args),
        orcaComment: (...args) => store.orcaComment(...args)
      },
      lineageAncestors(db, dispatchId),
      message
    )
    if (noted.length > 0) {
      items.changed(noted)
      await items.sendOwedMail()
    }
  } catch (error) {
    console.warn('[bots] noting an owner message to an item worker failed', error)
  }
}
