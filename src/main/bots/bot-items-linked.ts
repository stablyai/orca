// Items other items link (`item:<uid>`): what the link shows, and telling the linking items' lists when it changes.
import { botItemsChangeScope, type BotChangeScope } from '../../shared/bots/bot-change-scope'
import type { BotItemLinkedItem } from '../../shared/bots/bot-item-linked-item'
import type { AutomationsById, WorkerRead } from './bot-items-link-join'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemLinkTargets } from './bot-items-reads'
import type { BotItemLinkedRow } from './bot-items-view-rows'

/** An `item:` link's target as its link shows it, its bot named as this host names it. */
export function linkedItemView(
  row: BotItemLinkedRow | undefined,
  nameOf: (botId: string) => string | null
): BotItemLinkedItem | null {
  return row
    ? {
        number: row.number,
        owner: { botId: row.ownerBotId, name: nameOf(row.ownerBotId) },
        title: row.title,
        status: row.status
      }
    : null
}

/** Tells the bots whose items link `target` to re-read them; with more than a page linking it, every
 *  bot's items re-read. A failed read only warns. */
export function notifyItemsLinking(
  store: BotItemsRemote | null,
  target: BotItemLinkTargets,
  notify: (scope: BotChangeScope) => void
): void {
  void store
    ?.itemsLinkingItems(target)
    .then(({ linking, more }) => {
      const scope = more ? { kinds: ['items' as const] } : botItemsChangeScope(linking)
      if (scope) {
        notify(scope)
      }
    })
    .catch((error: unknown) => console.warn('[bots] items: could not find linking items', error))
}

/** What the reads behind an item's links found for one of them. */
export type BotItemLinkFacts = {
  /** Absent: its worker couldn't be read. */
  worker?: WorkerRead
  automationsById?: AutomationsById
  /** What an `item:` link points at; null when it can't be read. */
  linked?: BotItemLinkedItem | null
}
