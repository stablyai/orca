import type { Actor, Budget, BudgetScope, Id, Spend } from './records'
import type { RunUsage, UsageQuery, UsageTotals } from './usage'

export type BudgetDecision = { allowed: true } | { allowed: false; reason: string }

export type BudgetService = {
  list: (actor: Actor) => Promise<Budget[]>
  set: (actor: Actor, budget: Omit<Budget, 'spent'>) => Promise<Budget>
  /**
   * A repeated `uid` is counted once, so a retry after a lost reply is safe. With `usage`, a cost
   * nobody knows is kept as unknown usage and adds no spend.
   */
  record: (
    actor: Actor,
    spend: Omit<Spend, 'at'> & { uid?: string; usage?: RunUsage }
  ) => Promise<void>
  spend: (actor: Actor, scope: BudgetScope) => Promise<Spend[]>
  /** Token and cost totals of agent sessions, for whoever may read the spend they belong to. */
  usage: (actor: Actor, query: UsageQuery) => Promise<UsageTotals>
  mayClaim: (actor: Actor, ticketId: Id, machineId: Id) => Promise<BudgetDecision>
}
