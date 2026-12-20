import type { Actor, Id, Timestamp } from './records'

/** Counts leave out cancelled tickets. */
export type TicketProgress = { done: number; total: number }

export type Milestone = {
  id: Id
  goalId: Id
  title: string
  ticketIds: Id[]
  progress: TicketProgress
}

export type Goal = {
  id: Id
  title: string
  metric: string
  target: number
  current: number
  budget: number
  deadline: Timestamp
  createdAt: Timestamp
  closedAt: Timestamp | null
  spent: number
  progress: TicketProgress
  /** Open, and the metric is behind the time passed or money is spent faster than time. */
  offTrack: boolean
  milestones: Milestone[]
}

export type NewGoal = Pick<Goal, 'title' | 'metric' | 'target' | 'budget' | 'deadline'>

export type GoalService = {
  list: (actor: Actor) => Promise<Goal[]>
  create: (actor: Actor, goal: NewGoal) => Promise<Goal>
  addMilestone: (actor: Actor, milestone: { goalId: Id; title: string }) => Promise<Milestone>
  /** A ticket belongs to one milestone; linking it again moves it. */
  link: (actor: Actor, milestoneId: Id, ticketId: Id) => Promise<void>
  measure: (actor: Actor, goalId: Id, current: number) => Promise<void>
  /** Closes a finished or dropped goal, or reopens it. */
  setClosed: (actor: Actor, goalId: Id, closed: boolean) => Promise<void>
}
