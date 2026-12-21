import type {
  QuiboAgentClaim,
  QuiboApprovalItem,
  QuiboEngineTicket,
  QuiboMachineSummary,
  QuiboOrgSnapshot,
  QuiboOrgSummary,
  QuiboProjectSummary
} from '../../shared/quibo/control-room-types'
import type { ConfiguredQuiboOrg } from './org-registry'

const OFFLINE_MACHINE_MS = 90_000
const NEEDS_HUMAN_STATUSES = new Set(['needs-approval', 'needs-owner'])
const DONE_STATUSES = new Set(['done', 'cancelled'])

export type RawEngineTicket = {
  id: string
  number: number
  title: string
  body?: string
  status: string
  reason?: string | null
  workflowName?: string | null
  updatedAt: string
}

export type RawEngineApproval = {
  id: string
  ticketId: string
  kind?: string
  summary?: string
  decision?: string
  createdAt?: string
}

export type RawEngineClaim = {
  ticketId: string
  machineId: string
  role?: string | null
  claimedAt?: string
  expiresAt?: string
}

export type RawEngineMachine = {
  id: string
  name: string
  runAgents?: boolean
  lastSeenAt?: string | null
}

export function offlineSnapshot(
  org: QuiboOrgSummary,
  notionConnected: boolean,
  syncedAt: string
): QuiboOrgSnapshot {
  return {
    org,
    online: false,
    error: org.error,
    actorKind: null,
    notionConnected,
    notionDataSourceName: null,
    tickets: [],
    approvals: [],
    claims: [],
    machines: [],
    projects: [],
    syncedAt
  }
}

export function mapOnlineSnapshot(input: {
  org: ConfiguredQuiboOrg
  actorKind: string | null
  notionConnected: boolean
  rawTickets: RawEngineTicket[]
  rawApprovals: RawEngineApproval[]
  rawClaims: RawEngineClaim[]
  rawMachines: RawEngineMachine[]
  rawProjects: { id?: string; name?: string }[]
  syncedAt: string
}): QuiboOrgSnapshot {
  const canDecide = input.actorKind === 'person'
  const tickets: QuiboEngineTicket[] = [...input.rawTickets]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((t) => ({
      id: t.id,
      number: t.number,
      cardId: `T-${t.number}`,
      title: t.title,
      body: t.body ?? '',
      status: t.status,
      reason: t.reason ?? null,
      workflowName: t.workflowName ?? null,
      updatedAt: t.updatedAt
    }))

  const ticketById = new Map(tickets.map((t) => [t.id, t] as const))
  const machineById = new Map(input.rawMachines.map((m) => [m.id, m] as const))

  const approvals: QuiboApprovalItem[] = input.rawApprovals
    .filter((a) => a.decision === 'pending')
    .map((a) => {
      const ticket = ticketById.get(a.ticketId)
      return {
        id: a.id,
        ticketId: a.ticketId,
        cardId: ticket?.cardId ?? a.ticketId,
        ticketTitle: ticket?.title ?? 'Pending approval',
        kind: a.kind ?? 'approval',
        summary: a.summary || ticket?.reason || 'Waiting for your review',
        createdAt: a.createdAt ?? input.syncedAt,
        status: a.decision ?? 'pending',
        canDecide
      }
    })

  const claims: QuiboAgentClaim[] = input.rawClaims.map((c) => {
    const ticket = ticketById.get(c.ticketId)
    const machine = machineById.get(c.machineId)
    return {
      ticketId: c.ticketId,
      cardId: ticket?.cardId ?? c.ticketId,
      ticketTitle: ticket?.title ?? c.ticketId,
      machineId: c.machineId,
      machineName: machine?.name ?? c.machineId,
      role: c.role ?? null,
      claimedAt: c.claimedAt ?? input.syncedAt,
      expiresAt: c.expiresAt ?? input.syncedAt,
      status: ticket?.status ?? 'running'
    }
  })

  const now = Date.now()
  const machines: QuiboMachineSummary[] = input.rawMachines.map((m) => ({
    id: m.id,
    name: m.name,
    runAgents: Boolean(m.runAgents),
    lastSeenAt: m.lastSeenAt ?? null,
    online: Boolean(m.lastSeenAt && now - Date.parse(m.lastSeenAt) < OFFLINE_MACHINE_MS)
  }))

  const projects: QuiboProjectSummary[] = []
  for (const p of input.rawProjects) {
    if (typeof p?.name === 'string' && p.name.length > 0) {
      projects.push({ id: p.id ?? p.name, name: p.name, branch: null, liveSessions: 0 })
    }
  }

  const needsHumanCount = tickets.filter((t) => NEEDS_HUMAN_STATUSES.has(t.status)).length
  const openTasksCount = tickets.filter((t) => !DONE_STATUSES.has(t.status)).length
  const runningTicketsCount = tickets.filter((t) => t.status === 'running').length

  const summary: QuiboOrgSummary = {
    id: input.org.id,
    name: input.org.name,
    initials: input.org.initials,
    engineUrl: input.org.engineUrl,
    online: true,
    needsYouCount: Math.max(approvals.length, needsHumanCount),
    openTasksCount,
    runningAgentsCount: Math.max(claims.length, runningTicketsCount),
    error: null
  }

  return {
    org: summary,
    online: true,
    error: null,
    actorKind: input.actorKind,
    notionConnected: input.notionConnected,
    notionDataSourceName: null,
    tickets,
    approvals,
    claims,
    machines,
    projects,
    syncedAt: input.syncedAt
  }
}
