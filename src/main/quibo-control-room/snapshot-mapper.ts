import { remoteKey } from '../../packages/quibo/src/workers/worker-org'
import type {
  QuiboAgentClaim,
  QuiboApprovalItem,
  QuiboEngineTicket,
  QuiboMachineSummary,
  QuiboOrgSnapshot,
  QuiboOrgSummary,
  QuiboProjectSummary
} from '../../shared/quibo/control-room-types'
import { countEngineAgents } from '../../shared/quibo/waiting-agents'
import type {
  RawEngineApproval,
  RawEngineClaim,
  RawEngineMachine,
  RawEngineProject,
  RawEngineTicket
} from './engine-records'
import { needsYouMarker } from './needs-you-marker'
import type { ConfiguredQuiboOrg } from './org-registry'

const OFFLINE_MACHINE_MS = 90_000
const NEEDS_HUMAN_STATUSES = new Set(['needs-approval', 'needs-owner'])
/** The engine's database version that added internal tickets. */
const INTERNAL_TICKETS_SCHEMA = 43
const DONE_STATUSES = new Set(['done', 'cancelled'])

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
    actorRole: null,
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
  actorRole: string | null
  actorMachineId: string | null
  schemaVersion: number | null
  notionConnected: boolean
  rawTickets: RawEngineTicket[]
  rawApprovals: RawEngineApproval[]
  rawClaims: RawEngineClaim[]
  rawMachines: RawEngineMachine[]
  rawProjects: (RawEngineProject & { remoteUrl: string | null })[]
  unread: string[]
  syncedAt: string
}): QuiboOrgSnapshot {
  const canDecide = input.actorKind === 'person'
  const appNames = new Map(input.rawProjects.map(({ id, name }) => [id, name] as const))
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
      ...(t.awaitingLaunch ? { awaitingLaunch: true } : {}),
      ...(t.internal ? { internal: true, assignedTo: t.assignedTo ?? null } : {}),
      ...(t.groupId
        ? { groupId: t.groupId, appName: (t.projectId && appNames.get(t.projectId)) || undefined }
        : {}),
      ...(t.heldBy ? { heldBy: t.heldBy } : {}),
      ...(t.externalId ? { externalId: t.externalId } : {}),
      ...(t.externalKey ? { externalKey: t.externalKey } : {}),
      ...(t.external ? { external: t.external } : {}),
      // The engine's own time of a synced ticket is only when the sync found it.
      createdAt: (t.external ? t.external.createdAt : t.createdAt) ?? undefined,
      updatedAt: t.updatedAt,
      facts: t.facts ?? null,
      pullRequest: t.pullRequest,
      lastRun: t.lastRun,
      ...(t.place ? { place: t.place } : {})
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
        summary:
          a.approver === 'owner'
            ? (ticket?.status === 'needs-approval' && ticket.reason) ||
              `Waiting for the owner to approve ${a.step ?? 'this step'}`
            : a.summary || ticket?.reason || 'Waiting for your review',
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
    kind: m.kind === 'computer' || m.kind === 'cloud' ? m.kind : null,
    runAgents: Boolean(m.runAgents),
    // An open app says nothing about the agents of a computer that runs them.
    lastSeenAt:
      [m.lastSeenAt, m.runAgents ? null : m.lastConnectedAt]
        .filter((at) => typeof at === 'string')
        .sort()
        .at(-1) ?? null,
    // An older engine sends no `lastConnectedAt`, so there it stays unknown.
    ...(m.lastConnectedAt === null && !m.lastSeenAt && !m.connected
      ? { neverConnected: true }
      : {}),
    // A computer that runs agents must prove it with heartbeats; for any other, an open app is enough.
    online:
      Boolean(m.lastSeenAt && now - Date.parse(m.lastSeenAt) < OFFLINE_MACHINE_MS) ||
      Boolean(m.connected && !m.runAgents),
    maxConcurrent: m.maxConcurrent ?? null,
    blockedReason: m.blockedReason ?? null
  }))

  const projects: QuiboProjectSummary[] = []
  for (const p of input.rawProjects) {
    if (p.name) {
      const path = p.repo && !remoteKey(p.repo) ? p.repo : p.folder
      projects.push({
        id: p.id ?? p.name,
        name: p.name,
        branch: null,
        liveSessions: 0,
        repo: { remote: remoteKey(p.remoteUrl ?? ''), path: path || null }
      })
    }
  }

  const needsHumanCount = tickets.filter((t) => NEEDS_HUMAN_STATUSES.has(t.status)).length
  const openTasksCount = tickets.filter((t) => !DONE_STATUSES.has(t.status)).length
  const agents = countEngineAgents(tickets, claims)

  const summary: QuiboOrgSummary = {
    id: input.org.id,
    name: input.org.name,
    initials: input.org.initials,
    engineUrl: input.org.engineUrl,
    online: true,
    needsYouCount: Math.max(approvals.length, needsHumanCount),
    needsYouMarker: needsYouMarker(input.rawTickets, input.rawApprovals),
    openTasksCount,
    runningAgentsCount: agents.running,
    waitingAgentsCount: agents.waiting,
    error: null
  }

  return {
    org: summary,
    online: true,
    error: null,
    actorKind: input.actorKind,
    actorRole: input.actorRole,
    actorMachineId: input.actorMachineId,
    notionConnected: input.notionConnected,
    notionDataSourceName: null,
    tickets,
    approvals,
    claims,
    machines,
    projects,
    unread: input.unread,
    internalTickets: (input.schemaVersion ?? 0) >= INTERNAL_TICKETS_SCHEMA,
    syncedAt: input.syncedAt
  }
}
