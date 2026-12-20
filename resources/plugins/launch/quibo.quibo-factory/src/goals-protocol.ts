export type GoalMilestone = { id: string; title: string; done: number; total: number }

export type GoalSummary = {
  id: string
  title: string
  metric: string
  current: number
  target: number
  spent: number
  budget: number
  deadline: string
  done: number
  total: number
  offTrack: boolean
  milestones: GoalMilestone[]
}

export type GoalsView = {
  configured: boolean
  goals: GoalSummary[]
  error: string | null
  sample?: boolean
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging requires an interface
  interface PanelRequests {
    goals: { params: null; result: GoalsView }
  }
}
