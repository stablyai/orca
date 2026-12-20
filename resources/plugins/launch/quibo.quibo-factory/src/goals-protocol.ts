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
  closed: boolean
  offTrack: boolean
  milestones: GoalMilestone[]
}

export type GoalsView = {
  configured: boolean
  goals: GoalSummary[]
  error: string | null
  sample?: boolean
  organisation?: string | null
  tickets?: { id: string; title: string }[]
}

export type GoalChange =
  | { action: 'create'; title: string; metric: string; target: string; budget: string; deadline: string }
  | { action: 'addMilestone'; goalId: string; title: string }
  | { action: 'link'; milestoneId: string; ticketId: string }
  | { action: 'measure'; goalId: string; current: string }
  | { action: 'close' | 'reopen'; goalId: string }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging requires an interface
  interface PluginRequests {
    goals: { input: null; output: GoalsView }
    goalSave: {
      input: GoalChange & { organisation: string }
      output: { error: string | null }
    }
  }
}
