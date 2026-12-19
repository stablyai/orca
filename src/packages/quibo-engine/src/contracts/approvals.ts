import type { Actor, Id, Timestamp } from './records'

export type Approval = {
  id: Id
  ticketId: Id
  step: string
  requestedAt: Timestamp
  decision: 'pending' | 'approved' | 'rejected'
  decidedBy: Id | null
}

export type ApprovalService = {
  list: (actor: Actor, ticketId?: Id) => Promise<Approval[]>
  /** Pauses the run; the claim is kept and no model is called. */
  request: (actor: Actor, ticketId: Id, step: string) => Promise<Approval>
  /** Refuses any actor that is not a person. */
  decide: (actor: Actor, approvalId: Id, decision: 'approved' | 'rejected') => Promise<Approval>
  allowMachineOnce: (actor: Actor, ticketId: Id, machineId: Id) => Promise<void>
}
