// How the Bots page lays bots out: those that need the owner first, then those working, each with its
// asks and its work under it; then bots with an unread reply; the quiet ones fold into one row.
import type { BotPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'

export type BotViewGroups<T> = {
  /** Needs you, then working (a new reply too), each in the sidebar's order. */
  active: T[]
  unread: T[]
  quiet: T[]
}

type GroupFact = { sortSignal: BotPreviewSignal; status: WorktreeStatus }

/** 0 needs you, 1 working, 2 unread, 3 quiet. A new reply outranks work in the sidebar, but here a bot
 *  with one that still works keeps its column, or its running work would hide behind the reply. */
function botViewRank(fact: GroupFact): number {
  if (fact.sortSignal === 'attention') {
    return 0
  }
  if (
    fact.sortSignal === 'working' ||
    (fact.sortSignal === 'unread' && (fact.status === 'working' || fact.status === 'monitoring'))
  ) {
    return 1
  }
  return fact.sortSignal === 'unread' ? 2 : 3
}

/** Whether the bot gets a column with its asks and work under it (and their host reads). */
export function botViewIsActive(fact: GroupFact): boolean {
  return botViewRank(fact) <= 1
}

export function botViewGroups<T extends GroupFact>(facts: readonly T[]): BotViewGroups<T> {
  const ranked = facts.map((fact, index) => ({ fact, index, rank: botViewRank(fact) }))
  const of = (rank: number) => ranked.filter((entry) => entry.rank === rank).map(({ fact }) => fact)
  return {
    active: [...of(0), ...of(1)],
    unread: of(2),
    quiet: of(3)
  }
}
