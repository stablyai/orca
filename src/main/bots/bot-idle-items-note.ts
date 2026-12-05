// The note a bot chat's turn gets on its own idle items: In progress ones nothing runs for, and
// Waiting ones nothing linked has woken for a day, each said once until it changes.
import { BOT_ACTIVE_WORK, type BotItemInChat, type BotTurnNote } from './bot-active-work'
import { waitingIdleText } from './bot-item-waiting-wake'

const IDLE_MEMO_MAX = 500
/** Said Waiting items a chat keeps while reads leave them out. */
const WAITING_KEPT_MAX = 500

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
  // A few Waiting ones a note; the rest stay unsaid, so they come up once these are handled.
  const waiting = fresh
    .filter((item) => item.waiting)
    .map((item) => item.number)
    .slice(0, BOT_ACTIVE_WORK.rows)
  const unsaid = new Set(fresh.filter((item) => item.waiting).map((item) => item.number))
  for (const number of waiting) {
    unsaid.delete(number)
  }
  const text = [workingIdleText(working), waitingIdleText(waiting)].filter(Boolean).join('\n')
  // Waiting items come from a partial read: one said that this read didn't have stays said.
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
        ...own
          .filter((item) => !unsaid.has(item.number))
          .map((item): [number, string] => [item.number, saidKey(item)])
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
