import type { Actor, Id, Timestamp } from './records'

export type Approval = {
  id: Id
  ticketId: Id
  step: string
  requestedAt: Timestamp
  decision: 'pending' | 'approved' | 'rejected'
  decidedBy: Id | null
  /** 'owner' when only the owner role may decide; null for any member. Fixed at the request. */
  approver: 'owner' | null
  /** The claim whose run asked last; null on requests older than this field. */
  claimNumber: number | null
}

export type ApprovalService = {
  list: (actor: Actor, ticketId?: Id) => Promise<Approval[]>
  /** Pauses the run; the claim is kept and no model is called. */
  request: (
    actor: Actor,
    ticketId: Id,
    step: string,
    approver?: Approval['approver']
  ) => Promise<Approval>
  /** Refuses any actor that is not a person, and anyone but the owner where the request says so. */
  decide: (actor: Actor, approvalId: Id, decision: 'approved' | 'rejected') => Promise<Approval>
  allowMachineOnce: (actor: Actor, ticketId: Id, machineId: Id) => Promise<void>
}
