// The note a bot chat's turn gets on its own idle items: In progress ones nothing runs for, and
// Waiting ones nothing linked has woken for a day, each said once until it changes.
import { botItemEventId } from '../../shared/bots/bot-items'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { BotItemInChat, BotTurnNote } from './bot-active-work'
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
  const given = (): void => {
    memo.delete(sessionId)
    memo.set(
      sessionId,
      new Map([
        ...keptWaiting,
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

/** The idle items as they stand now. The section may be a few seconds old, so a Waiting item this
 *  chat would be told of stays only while it still waits, unchanged since the read (not closed, and
 *  no wait linked since). When that check fails or runs late, only those Waiting items are left out
 *  this turn; In progress ones and those already said stay. */
export async function botIdleItemsNow(
  idle: readonly BotItemInChat[],
  said: ReadonlyMap<number, string> | undefined,
  waitingNow: (uids: readonly string[]) => Promise<ReadonlyMap<string, string>>
): Promise<readonly BotItemInChat[]> {
  const unsaid = (item: BotItemInChat): boolean =>
    Boolean(item.waiting) && said?.get(item.number) !== saidKey(item)
  const uids = idle.flatMap((item) => (item.waiting && unsaid(item) ? [item.waiting.uid] : []))
  if (uids.length === 0) {
    return idle
  }
  const now = await withTimeout(
    waitingNow(uids).catch(() => null),
    IDLE_WAITING_CHECK_MS,
    null
  )
  return idle.filter(
    (item) => !item.waiting || !unsaid(item) || now?.get(item.waiting.uid) === item.key
  )
}

/** Of these items, those still Waiting, each with its newest event (an idle item's `key`). */
export async function botWaitingItemKeys(
  store: {
    list: (
      query: BotItemListQuery
    ) => { items: BotItemRecord[] } | Promise<{ items: BotItemRecord[] }>
  },
  botId: string,
  uids: readonly string[]
): Promise<ReadonlyMap<string, string>> {
  const { items } = await store.list({
    botId,
    statuses: ['waiting'],
    uids,
    limit: uids.length,
    counts: false
  })
  return new Map(items.map((item) => [item.uid, botItemEventId(item.lastEventId)]))
}
