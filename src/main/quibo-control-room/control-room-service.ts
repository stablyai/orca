import { z } from 'zod'
import type {
  QuiboActionResult,
  QuiboMachineHealth,
  QuiboOrgSnapshot,
  QuiboOrgSummary
} from '../../shared/quibo/control-room-types'
import { countEngineAgents } from '../../shared/quibo/waiting-agents'
import { createRemoteReader } from '../../packages/quibo/src/workers/worker-remotes'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { EngineClientError, engineConnect, engineRpc } from './engine-http-client'
import {
  EngineApprovalsSchema,
  EngineClaimsSchema,
  EngineMachinesSchema,
  EngineProjectsSchema,
  EngineTicketsSchema,
  type RawEngineProject
} from './engine-records'
import { buildMachineHealth, readNotionConnected } from './machine-health'
import { needsYouMarker } from './needs-you-marker'
import { readOrganisationIds } from './org-stable-ids'
import { listConfiguredOrgs, readOrgEngineToken, type ConfiguredQuiboOrg } from './org-registry'
import { mapOnlineSnapshot, offlineSnapshot } from './snapshot-mapper'
import { readOrgWorkerCap, totalWorkerCap } from './worker-cap'

const NEEDS_HUMAN_STATUSES = new Set(['needs-approval', 'needs-owner'])
const DONE_STATUSES = new Set(['done', 'cancelled'])

const remoteReader = createRemoteReader()

export function friendlyEngineError(error: unknown): string {
  if (error instanceof EngineClientError) {
    return error.message
  }
  return 'Could not reach this organisation engine right now. Make sure the engine service is running on the selected computer.'
}

async function probeOrgSummary(org: ConfiguredQuiboOrg): Promise<QuiboOrgSummary> {
  const token = await readOrgEngineToken(org.engineTokenFile)
  if (!token) {
    return {
      id: org.id,
      name: org.name,
      initials: org.initials,
      engineUrl: org.engineUrl,
      online: false,
      needsYouCount: 0,
      openTasksCount: 0,
      runningAgentsCount: 0,
      error: 'Connect this organisation engine in Settings to load live data.'
    }
  }
  try {
    const [tickets, approvals, claims] = await Promise.all([
      engineRpc(org.engineUrl, token, 'tickets.list', EngineTicketsSchema, [], 3500),
      engineRpc(org.engineUrl, token, 'approvals.list', EngineApprovalsSchema, [], 3500).catch(
        () => []
      ),
      engineRpc(org.engineUrl, token, 'claims.list', EngineClaimsSchema, [], 3500).catch(() => [])
    ])
    const pendingApprovals = approvals.filter((a) => a.decision === 'pending')
    const needsHumanTickets = tickets.filter((t) => NEEDS_HUMAN_STATUSES.has(t.status))
    const openTasks = tickets.filter((t) => !DONE_STATUSES.has(t.status))
    const agents = countEngineAgents(tickets, claims)
    return {
      id: org.id,
      name: org.name,
      initials: org.initials,
      engineUrl: org.engineUrl,
      online: true,
      needsYouCount: Math.max(pendingApprovals.length, needsHumanTickets.length),
      needsYouMarker: needsYouMarker(tickets, approvals),
      openTasksCount: openTasks.length,
      runningAgentsCount: agents.running,
      waitingAgentsCount: agents.waiting,
      error: null
    }
  } catch (error) {
    return {
      id: org.id,
      name: org.name,
      initials: org.initials,
      engineUrl: org.engineUrl,
      online: false,
      needsYouCount: 0,
      openTasksCount: 0,
      runningAgentsCount: 0,
      error: friendlyEngineError(error)
    }
  }
}

// Null rather than a failed list: the organisation still works, but its Notion connection is unknown.
async function readStableIds(orgs: readonly ConfiguredQuiboOrg[]): Promise<(string | null)[]> {
  return readOrganisationIds(orgs).catch(() => orgs.map(() => null))
}

async function readOrgNotionConnected(
  org: ConfiguredQuiboOrg | null,
  runtime: OrcaRuntimeService,
  userDataPath?: string
): Promise<boolean> {
  const orgs = await listConfiguredOrgs(userDataPath)
  const id = (await readStableIds(orgs))[orgs.findIndex((entry) => entry.name === org?.name)]
  return id ? readNotionConnected(runtime, id) : false
}

export async function listQuiboOrgs(userDataPath?: string): Promise<QuiboOrgSummary[]> {
  const orgs = await listConfiguredOrgs(userDataPath)
  const [ids, summaries] = await Promise.all([
    readStableIds(orgs),
    Promise.all(orgs.map((org) => probeOrgSummary(org)))
  ])
  return summaries.map((summary, index) => ({ ...summary, stableId: ids[index] }))
}

export async function resolveOrg(
  orgName: string,
  userDataPath?: string
): Promise<ConfiguredQuiboOrg | null> {
  const orgs = await listConfiguredOrgs(userDataPath)
  return (
    orgs.find(
      (entry) =>
        entry.name === orgName ||
        entry.id === orgName ||
        entry.name.toLowerCase() === orgName.toLowerCase()
    ) ?? null
  )
}

async function withRemotes(
  projects: readonly RawEngineProject[]
): Promise<(RawEngineProject & { remoteUrl: string | null })[]> {
  const located = await remoteReader.projects(
    projects.map(({ repo, folder }) => ({ repo: repo ?? null, folder: folder ?? null }))
  )
  return projects.map((project, index) => ({ ...project, remoteUrl: located[index].remoteUrl }))
}

export async function getQuiboOrgSnapshot(
  orgName: string,
  runtime: OrcaRuntimeService,
  userDataPath?: string
): Promise<QuiboOrgSnapshot> {
  const org = await resolveOrg(orgName, userDataPath)
  const syncedAt = new Date().toISOString()
  const notionConnected = await readOrgNotionConnected(org, runtime, userDataPath)
  if (!org) {
    return offlineSnapshot(
      {
        id: orgName,
        name: orgName,
        initials: orgName.slice(0, 2).toUpperCase() || '?',
        engineUrl: '',
        online: false,
        needsYouCount: 0,
        openTasksCount: 0,
        runningAgentsCount: 0,
        error:
          'Organisation not found on this computer. Pick another organisation or add one in Settings.'
      },
      notionConnected,
      syncedAt
    )
  }
  const token = await readOrgEngineToken(org.engineTokenFile)
  if (!token) {
    return offlineSnapshot(
      {
        id: org.id,
        name: org.name,
        initials: org.initials,
        engineUrl: org.engineUrl,
        online: false,
        needsYouCount: 0,
        openTasksCount: 0,
        runningAgentsCount: 0,
        error: 'Connect this organisation engine in Settings to load live data.'
      },
      notionConnected,
      syncedAt
    )
  }
  const unread: string[] = []
  const emptyIfUnread = (list: string) => (): [] => {
    unread.push(list)
    return []
  }
  try {
    const [connectInfo, rawTickets, rawApprovals, rawClaims, rawMachines, rawProjects] =
      await Promise.all([
        engineConnect(org.engineUrl, token),
        engineRpc(org.engineUrl, token, 'tickets.list', EngineTicketsSchema),
        engineRpc(org.engineUrl, token, 'approvals.list', EngineApprovalsSchema).catch(
          emptyIfUnread('approvals')
        ),
        engineRpc(org.engineUrl, token, 'claims.list', EngineClaimsSchema).catch(
          emptyIfUnread('claims')
        ),
        engineRpc(org.engineUrl, token, 'machines.list', EngineMachinesSchema).catch(
          emptyIfUnread('machines')
        ),
        engineRpc(org.engineUrl, token, 'members.projects', EngineProjectsSchema)
          .then(withRemotes)
          .catch(emptyIfUnread('projects'))
      ])
    return mapOnlineSnapshot({
      org,
      actorKind: connectInfo.actor?.kind ?? null,
      actorRole: connectInfo.actor?.role ?? null,
      actorMachineId: connectInfo.actor?.machineId ?? null,
      schemaVersion: connectInfo.schemaVersion ?? null,
      notionConnected,
      rawTickets,
      rawApprovals,
      rawClaims,
      rawMachines,
      rawProjects,
      unread,
      syncedAt
    })
  } catch (error) {
    return offlineSnapshot(
      {
        id: org.id,
        name: org.name,
        initials: org.initials,
        engineUrl: org.engineUrl,
        online: false,
        needsYouCount: 0,
        openTasksCount: 0,
        runningAgentsCount: 0,
        error: friendlyEngineError(error)
      },
      notionConnected,
      syncedAt
    )
  }
}

export async function decideQuiboApproval(
  args: { orgName: string; approvalId: string; decision: 'approved' | 'rejected'; note?: string },
  userDataPath?: string
): Promise<QuiboActionResult> {
  const org = await resolveOrg(args.orgName, userDataPath)
  if (!org) {
    return { ok: false, error: 'Organisation not found on this computer.' }
  }
  const token = await readOrgEngineToken(org.engineTokenFile)
  if (!token) {
    return { ok: false, error: 'This organisation engine is not connected yet.' }
  }
  try {
    await engineRpc(org.engineUrl, token, 'approvals.decide', z.unknown(), [
      args.approvalId,
      args.decision,
      // An older engine takes no note at all.
      ...(args.note ? [args.note] : [])
    ])
    return { ok: true }
  } catch (error) {
    return { ok: false, error: friendlyEngineError(error) }
  }
}

type TicketRef = { orgName: string; ticketId: string }

async function callOnTicket(
  method: 'dispatcher.launch' | 'recovery.cancel',
  args: TicketRef,
  userDataPath?: string
): Promise<QuiboActionResult> {
  const org = await resolveOrg(args.orgName, userDataPath)
  if (!org) {
    return { ok: false, error: 'Organisation not found on this computer.' }
  }
  const token = await readOrgEngineToken(org.engineTokenFile)
  if (!token) {
    return { ok: false, error: 'This organisation engine is not connected yet.' }
  }
  try {
    const answer = await engineRpc(org.engineUrl, token, method, z.unknown(), [args.ticketId])
    // A launch answers why nothing started; a cancel answers nothing.
    return typeof answer === 'string' ? { ok: true, waitsFor: answer } : { ok: true }
  } catch (error) {
    return { ok: false, error: friendlyEngineError(error) }
  }
}

export const launchQuiboTicket = (
  args: TicketRef,
  userDataPath?: string
): Promise<QuiboActionResult> => callOnTicket('dispatcher.launch', args, userDataPath)

/** The engine stops the ticket's agent first; until it is gone the ticket is `stopping`. */
export const cancelQuiboTicket = (
  args: TicketRef,
  userDataPath?: string
): Promise<QuiboActionResult> => callOnTicket('recovery.cancel', args, userDataPath)

export async function getQuiboMachineHealth(
  runtime: OrcaRuntimeService,
  userDataPath?: string
): Promise<QuiboMachineHealth> {
  const configured = await listConfiguredOrgs(userDataPath).catch(() => [])
  const orgs = await Promise.all(
    configured.map(async (org) => {
      const [summary, cap] = await Promise.all([probeOrgSummary(org), readOrgWorkerCap(org)])
      return { summary, cap }
    })
  )
  return buildMachineHealth(
    runtime,
    orgs.map((org) => org.summary),
    totalWorkerCap(orgs)
  )
}
