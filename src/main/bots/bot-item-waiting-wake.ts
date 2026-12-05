// What a bot is told when a Waiting item has nothing linked that will wake it: on the write that sets
// Waiting, and in the idle note once the item has sat that way for a day.
import { BOT_ORCA_CLI } from './bot-preamble'

/** How to link the wait that should wake the bot; `itemArg` is a number or `<n>`. */
function linkWaitHint(itemArg: string): string {
  return `\`${BOT_ORCA_CLI} bot item link ${itemArg} automation:<id>\``
}

/** One line on `bot item set --status waiting` when no active wait or live worker is linked. */
export function botItemWaitingNoWakeWarning(number: number): string {
  return `Warning: no wait or worker is linked to this item. Unless auto-continue wakes you, link your wait: ${linkWaitHint(String(number))}`
}

/** The idle note's line on Waiting items nothing linked has woken for a day; '' for none. */
export function waitingIdleText(numbers: readonly number[]): string {
  if (numbers.length === 0) {
    return ''
  }
  const itemArg = numbers.length === 1 ? String(numbers[0]) : '<n>'
  const fix = `check what it waits on, then link its wait (${linkWaitHint(itemArg)}), set Needs you, or pick it back up.`
  return numbers.length === 1
    ? `[Orca: Item ${numbers[0]} has been Waiting over a day with nothing linked to wake you: ${fix}]`
    : `[Orca: Items ${numbers.join(', ')} have been Waiting over a day with nothing linked to wake you: ${fix}]`
}
