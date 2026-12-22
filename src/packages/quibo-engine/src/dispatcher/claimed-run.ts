import type { Actor, Claim, Project, Ticket, WorkflowStep } from '../contracts'

/** What a run waits for without an agent at work, if anything. */
export type WaitingOn = 'approval' | 'answer' | 'github' | null

export type ClaimedRun = {
  actor: Actor
  ticket: Ticket
  claim: Claim
  project: Project
  steps: WorkflowStep[]
  pollMs: number
  /** The agent is already running from an earlier engine: take it back, start nothing. */
  readopt?: boolean
  isStopping: () => boolean
  /** Called once the ticket's status shows what this run is doing. */
  reportStarted: () => void
  /** A run that waits does not take up a place in the queue. */
  setWaitingOn: (waitingOn: WaitingOn) => void
}
