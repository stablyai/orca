import type {
  ExternalHolder,
  ExternalTicket,
  StandingAgent,
  Ticket,
  TicketStatus
} from '../contracts'

export type TicketRow = {
  id: string
  number: number
  project_id: string
  title: string
  body: string
  status: TicketStatus
  priority: number
  version: number
  workflow_name: string | null
  reason: string | null
  awaiting_launch: boolean
  internal: boolean
  assigned_to: StandingAgent | null
  group_id: string | null
  external_id: string | null
  external_key: string | null
  held_by: ExternalHolder | null
  external: ExternalTicket | null
  created_at: Date
  updated_at: Date
}

export function toTicket(row: TicketRow): Ticket {
  return {
    id: row.id,
    number: row.number,
    projectId: row.project_id,
    title: row.title,
    body: row.body,
    status: row.status,
    priority: row.priority,
    version: row.version,
    workflowName: row.workflow_name,
    reason: row.reason,
    awaitingLaunch: row.awaiting_launch,
    internal: row.internal,
    assignedTo: row.assigned_to,
    groupId: row.group_id,
    externalId: row.external_id,
    externalKey: row.external_key,
    heldBy: row.held_by,
    external: row.external,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  }
}
