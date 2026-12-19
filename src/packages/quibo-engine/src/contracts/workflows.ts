import type { Actor, Id, Machine, RunnerRule, Ticket, Workflow } from './records'

export const PINNED_OFFLINE_ESCALATION_MS = 30 * 60_000

export type Eligibility =
  | { kind: 'eligible' }
  | { kind: 'waiting'; reason: string }
  | { kind: 'needs-owner'; reason: string }

export type WorkflowService = {
  list: (actor: Actor) => Promise<Workflow[]>
  get: (actor: Actor, name: string) => Promise<Workflow>
  save: (actor: Actor, workflow: Workflow) => Promise<Workflow>
  /** Per-ticket runner override; null removes it. */
  setOverride: (actor: Actor, ticketId: Id, rule: RunnerRule | null) => Promise<void>
  eligibility: (actor: Actor, ticket: Ticket, machine: Machine) => Promise<Eligibility>
}
