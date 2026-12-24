import type { Ticket } from '../contracts'
import { waitsForLaunch } from '../tickets/waits-for-launch'

// Field by field: a field added to a record later is not exposed until listed here.
export const summary = (ticket: Ticket) => ({
  id: ticket.id,
  number: ticket.number,
  projectId: ticket.projectId,
  title: ticket.title,
  status: ticket.status,
  priority: ticket.priority,
  version: ticket.version,
  workflowName: ticket.workflowName,
  reason: ticket.reason,
  awaitingLaunch: waitsForLaunch(ticket),
  internal: ticket.internal ?? false,
  assignedTo: ticket.assignedTo ?? null,
  groupId: ticket.groupId ?? null,
  updatedAt: ticket.updatedAt
})
export const detail = (ticket: Ticket) => ({
  ...summary(ticket),
  body: ticket.body,
  createdAt: ticket.createdAt
})
