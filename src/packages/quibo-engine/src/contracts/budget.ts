import type { Actor, Budget, BudgetScope, Id, Spend } from './records'

export type BudgetDecision = { allowed: true } | { allowed: false; reason: string }

export type BudgetService = {
  list: (actor: Actor) => Promise<Budget[]>
  set: (actor: Actor, budget: Omit<Budget, 'spent'>) => Promise<Budget>
  /** A repeated `uid` is counted once, so a retry after a lost reply is safe. */
  record: (actor: Actor, spend: Omit<Spend, 'at'> & { uid?: string }) => Promise<void>
  spend: (actor: Actor, scope: BudgetScope) => Promise<Spend[]>
  mayClaim: (actor: Actor, ticketId: Id, machineId: Id) => Promise<BudgetDecision>
}
