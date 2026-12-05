// What a bot is told when a Waiting item has nothing linked that will wake it: on the write that sets
// Waiting, and in the idle note once the item has sat that way for a day.
import { BOT_ORCA_CLI } from './bot-preamble'

/** How to link the wait that should wake the bot; `itemArg` is a number or `<n>`. */
export function botItemLinkWaitHint(itemArg: string): string {
  return `\`${BOT_ORCA_CLI} bot item link ${itemArg} automation:<id>\``
}

/** One line on `bot item set --status waiting` when nothing linked will wake the bot for the item. */
export function botItemWaitingNoWakeWarning(number: number): string {
  return `Warning: nothing linked will wake you for this item. Link its wait: ${botItemLinkWaitHint(String(number))}`
}
