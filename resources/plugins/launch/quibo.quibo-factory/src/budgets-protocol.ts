export type BudgetScopeKind = 'global' | 'project' | 'machine' | 'ticket'

export type BudgetSummary = {
  scope: { kind: BudgetScopeKind; id: string | null }
  name: string
  tiers: number[]
  limit: number
  spent: number
}

export type DoctorCap = { maxConcurrent: number; maxPerWindow: number; windowMinutes: number }

export type BudgetsView = {
  organisation: string | null
  budgets: BudgetSummary[]
  /** Scopes that have no budget yet. */
  targets: { kind: BudgetScopeKind; id: string | null; name: string }[]
  doctor: DoctorCap | null
  error: string | null
  sample?: boolean
}

export type BudgetChange =
  | { action: 'budget'; scope: BudgetSummary['scope']; tiers: number[]; limit: number }
  | ({ action: 'doctor' } & DoctorCap)

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging requires an interface
  interface PluginRequests {
    budgets: { input: null; output: BudgetsView }
    budgetSave: {
      input: BudgetChange & { organisation: string }
      output: { error: string | null }
    }
  }
}
