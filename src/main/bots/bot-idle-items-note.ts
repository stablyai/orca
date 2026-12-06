// The note a bot chat's turn gets on its own idle items: In progress ones nothing runs for, and
// Waiting ones nothing linked has woken for a day, each said once until it changes.
import { type BotItem, botItemEventId, botItemHasWake } from '../../shared/bots/bot-items'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type {
  BotActiveWorkSection,
  BotIdleItem,
  BotItemInChat,
  BotTurnNote
} from './bot-active-work'
import type { BotItemListQuery } from './bot-items-reads'
import type { BotItemRecord } from './bot-items-schema'
import { waitingIdleText } from './bot-item-waiting-wake'

const IDLE_MEMO_MAX = 500
/** How long a turn waits on the check that the Waiting items its note names still wait. */
export const IDLE_WAITING_CHECK_MS = 500
/** Said Waiting items a chat keeps while reads leave them out. */
const WAITING_KEPT_MAX = 100

/** The note on idle items this chat hasn't heard of in their current state; null when none. `memo`
 *  holds, per chat, each idle item's state last said, recorded only once the note is delivered. */
export function botIdleItemsNote(
  memo: Map<string, Map<number, string>>,
  sessionId: string,
  idle: readonly BotItemInChat[],
  sessionForChat: (chatId: string) => string | null,
  /** Items this read knows the idle state of; absent: all of them. */
  known?: ReadonlySet<number>
): BotTurnNote | null {
  const own = idle.filter((item) => sessionForChat(item.chatId) === sessionId)
  const ownNumbers = new Set(own.map(({ number }) => number))
  const said = memo.get(sessionId) ?? new Map<number, string>()
  const fresh = own.filter((item) => said.get(item.number) !== saidKey(item))
  if (fresh.length === 0) {
    return null
  }
  const working = fresh.filter((item) => !item.waiting).map((item) => item.number)
  const waiting = fresh.filter((item) => item.waiting).map((item) => item.number)
  const text = [workingIdleText(working), waitingIdleText(waiting)].filter(Boolean).join('\n')
  // Only the newest Waiting items are read: one said that has since dropped out of them stays said.
  const keptWaiting = known
    ? [...said]
        .filter(([number, key]) => key.startsWith(WAITING_SAID) && !known.has(number))
        .slice(-WAITING_KEPT_MAX)
    : []
  // An idle item not routed here this turn (its chat's record unreadable, say) keeps what was said.
  const keptElsewhere = idle.flatMap(({ number }): [number, string][] => {
    const key = said.get(number)
    return key !== undefined && !ownNumbers.has(number) ? [[number, key]] : []
  })
  const given = (): void => {
    memo.delete(sessionId)
    memo.set(
      sessionId,
      new Map([
        ...keptWaiting,
        ...keptElsewhere,
        ...own.map((item): [number, string] => [item.number, saidKey(item)])
      ])
    )
    if (memo.size > IDLE_MEMO_MAX) {
      memo.delete(memo.keys().next().value ?? '')
    }
  }
  return { text, given }
}

const WAITING_SAID = 'w:'
const saidKey = (item: BotItemInChat): string =>
  item.waiting ? `${WAITING_SAID}${item.key}` : item.key

function workingIdleText(numbers: readonly number[]): string {
  if (numbers.length === 0) {
    return ''
  }
  const itemArg = numbers.length === 1 ? String(numbers[0]) : '<n>'
  const fix = `start the work, set Waiting with what wakes you, or set Needs you. If an agent already running in a terminal is doing it, hand it over with \`worker-start --terminal <handle> --item ${itemArg} --spec '...'\` so it counts.`
  return numbers.length === 1
    ? `[Orca: Item ${numbers[0]} is In progress but nothing is running for it: ${fix}]`
    : `[Orca: Items ${numbers.join(', ')} are In progress but nothing is running for them: ${fix}]`
}

/** The idle items as of this check. The section may be a few seconds old, so a Waiting item this
 *  chat would be told of stays only if, when checked, it still waits with no newer event since the
 *  read (not closed, no wait linked; a PR watch armed since is not an item event). A change after the
 *  check, while the turn's other reads finish, is not seen. When the check fails or runs past
 *  `timeoutMs` (at most `IDLE_WAITING_CHECK_MS`), only those Waiting items are left out this turn. */
export async function botIdleItemsNow(
  idle: readonly BotItemInChat[],
  {
    said,
    own,
    timeoutMs
  }: {
    /** What this chat was told (absent: told nothing, so each is checked). */
    said: ReadonlyMap<number, string> | undefined
    /** Whether the item is this chat's: only those are said here, so only they are checked. */
    own: (item: BotItemInChat) => boolean
    timeoutMs: number
  },
  waitingNow: (uids: readonly string[]) => Promise<ReadonlyMap<string, string>>
): Promise<readonly BotItemInChat[]> {
  const checked = (item: BotItemInChat): boolean =>
    Boolean(item.waiting) && own(item) && said?.get(item.number) !== saidKey(item)
  const uids = idle.flatMap((item) => (item.waiting && checked(item) ? [item.waiting.uid] : []))
  if (uids.length === 0) {
    return idle
  }
  const wait = Math.min(IDLE_WAITING_CHECK_MS, timeoutMs)
  const now =
    wait > 0
      ? await withTimeout(
          waitingNow(uids).catch(() => null),
          wait,
          null
        )
      : null
  return idle.filter(
    (item) => !item.waiting || !checked(item) || now?.get(item.waiting.uid) === item.key
  )
}

/** A turn's idle items, checked now (`botIdleItemsNow`): those for its note, with the chat each is
 *  said in (each chat routed once, before any await), the items the note's memo knows the state of (not those left out
 *  unchecked, so what was said of them stays said), and on a look-around opening, its facts. */
export async function botTurnIdleItems(
  work: Pick<BotActiveWorkSection, 'idle' | 'idleLookItems' | 'idleKnown'>,
  turn: {
    sessionId: string
    said: ReadonlyMap<number, string> | undefined
    /** A look-around opening names every idle item, so each of its Waiting ones is checked. */
    looking: boolean
    /** Undefined while the chat records can't say: no note, though a look still gets its facts. */
    sessionForChat: ((chatId: string) => string | null) | undefined
    timeoutMs: number
  },
  waitingNow: (uids: readonly string[]) => Promise<ReadonlyMap<string, string>>
): Promise<{
  items: readonly BotItemInChat[]
  sessionForChat: ((chatId: string) => string | null) | undefined
  known: ReadonlySet<number> | undefined
  lookItems: readonly BotIdleItem[]
}> {
  const idle = work.idle ?? []
  const lookNumbers = new Set(turn.looking ? work.idleLookItems?.map(({ number }) => number) : [])
  // Every chat is routed now, before the check is awaited: a route read later could add lineage
  // entries to a cache another turn of this bot has since retired, which nothing would prune.
  const route = turn.sessionForChat
  const routed = new Map<string, string | null>()
  for (const { chatId } of idle) {
    if (route && !routed.has(chatId)) {
      // A chat whose records can't be read is no one's this turn, like one the router can't place
      // (null); the note keeps what it said of such an item.
      let session: string | null
      try {
        session = route(chatId)
      } catch {
        session = null
      }
      routed.set(chatId, session)
    }
  }
  const sessionForChat = route && ((chatId: string): string | null => routed.get(chatId) ?? null)
  const items = await botIdleItemsNow(
    idle,
    {
      said: turn.looking ? undefined : turn.said,
      own: (item) =>
        lookNumbers.has(item.number) || sessionForChat?.(item.chatId) === turn.sessionId,
      timeoutMs: turn.timeoutMs
    },
    waitingNow
  )
  const kept = new Set(items.map(({ number }) => number))
  const left = new Set(idle.flatMap(({ number }) => (kept.has(number) ? [] : [number])))
  return {
    items,
    sessionForChat,
    known: work.idleKnown && new Set([...work.idleKnown].filter((number) => !left.has(number))),
    lookItems: (work.idleLookItems ?? []).filter(
      ({ number }) => lookNumbers.has(number) && kept.has(number)
    )
  }
}

/** Of these items, those still Waiting with nothing linked that will wake the bot now (a wait
 *  linked earlier may have been turned on since, which adds no item event), each with its newest
 *  event (an idle item's `key`). */
export async function botWaitingItemKeys(
  store: {
    list: (
      query: BotItemListQuery
    ) => { items: BotItemRecord[] } | Promise<{ items: BotItemRecord[] }>
  },
  botId: string,
  uids: readonly string[],
  views: (items: BotItemRecord[]) => Promise<readonly Pick<BotItem, 'uid' | 'links'>[]>
): Promise<ReadonlyMap<string, string>> {
  const { items } = await store.list({
    botId,
    statuses: ['waiting'],
    uids,
    limit: uids.length,
    counts: false
  })
  const woken = new Set(
    (await views(items)).flatMap((view) => (botItemHasWake(view) ? [view.uid] : []))
  )
  return new Map(
    items.flatMap((item): [string, string][] =>
      woken.has(item.uid) ? [] : [[item.uid, botItemEventId(item.lastEventId)]]
    )
  )
}
