import type {
  QuiboApprovalItem,
  QuiboEngineTicket,
  QuiboOrgSnapshot,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import { countEngineAgents } from '../../../../shared/quibo/waiting-agents'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { QuiboComputerOption, QuiboMachineOverview } from './quibo-shell-types'

export type QuiboWorkItemSource = {
  computerId: string
  computerName: string
  target: RuntimeClientTarget
  orgName: string
}

export type QuiboSourcedTicket = QuiboEngineTicket & {
  /** Unique across computers, unlike the engine's own id. */
  key: string
  /** Null when the owning computer is unknown: the item must not be acted on. */
  source: QuiboWorkItemSource | null
}

export type QuiboSourcedApproval = QuiboApprovalItem & {
  key: string
  source: QuiboWorkItemSource | null
  ticket: QuiboEngineTicket | null
}

export type QuiboWorkItems = {
  tickets: readonly QuiboSourcedTicket[]
  approvals: readonly QuiboSourcedApproval[]
  needsHumanTickets: readonly QuiboSourcedTicket[]
  /** Tickets waiting on a person that no listed approval already covers. */
  gateTickets: readonly QuiboSourcedTicket[]
}

/** A snapshot with the computer that served it, which may differ from the selected one. */
export type QuiboLoadedSnapshot = {
  snapshot: QuiboOrgSnapshot
  computerId: string
}

type SnapshotOrigin = QuiboLoadedSnapshot & { hostname?: string }

function sourceOf(
  { snapshot, computerId, hostname }: SnapshotOrigin,
  physicalComputers: readonly QuiboComputerOption[]
): QuiboWorkItemSource | null {
  const computer = physicalComputers.find((c) => c.id === computerId && !c.isAllMachines)
  return computer
    ? {
        computerId,
        computerName: hostname || computer.label,
        target: computer.target,
        orgName: snapshot.org.name
      }
    : null
}

type WorkItemsInput = {
  allMachines: boolean
  /** All Machines lists only this organisation's items; absent lists every one. */
  orgName?: string | null
  fleet: readonly QuiboMachineOverview[]
  loaded: QuiboLoadedSnapshot | null
  physicalComputers: readonly QuiboComputerOption[]
}

const CLOSED = new Set(['done', 'cancelled'])

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

// Why: engine ids are UUIDs that computers sharing or syncing an engine report alike; any other id is only unique per engine.
function itemIdentity({ computerId, snapshot }: SnapshotOrigin, id: string): string {
  return UUID.test(id) ? id.toLowerCase() : JSON.stringify([computerId, snapshot.org.name, id])
}

/** The same rule for a sourced item, whose key names its computer; `id` may be of its ticket. */
export function engineItemIdentity(item: { key: string; id: string }, id: string): string {
  return UUID.test(id) ? id.toLowerCase() : `${item.key.slice(0, -item.id.length)}${id}`
}

function dedupe<T>(
  entries: readonly { identity: string; item: T }[],
  isBetter: (candidate: T, current: T) => boolean
): T[] {
  const byIdentity = new Map<string, T>()
  for (const { identity, item } of entries) {
    const current = byIdentity.get(identity)
    if (current === undefined || isBetter(item, current)) {
      byIdentity.set(identity, item)
    }
  }
  return [...byIdentity.values()]
}

function listOrigins({ allMachines, orgName, fleet, loaded }: WorkItemsInput): SnapshotOrigin[] {
  // Until a machine's snapshot arrives, the selected computer's own snapshot is the best known.
  if (allMachines && fleet.some((entry) => entry.snapshot)) {
    return fleet.flatMap(({ snapshot, computer, health }) =>
      // Why: a computer without the selected organisation reports another one.
      snapshot && (orgName === undefined || snapshot.org.name === orgName)
        ? [{ snapshot, computerId: computer.id, hostname: health?.hostname }]
        : []
    )
  }
  return loaded ? [loaded] : []
}

function collectFromOrigins(
  origins: readonly SnapshotOrigin[],
  physicalComputers: readonly QuiboComputerOption[]
): QuiboWorkItems {
  const ticketEntries: { identity: string; item: QuiboSourcedTicket }[] = []
  const approvalEntries: { identity: string; item: QuiboSourcedApproval }[] = []
  const coveredTickets = new Set<string>()
  const identityByTicket = new Map<QuiboSourcedTicket, string>()

  for (const origin of origins) {
    const source = sourceOf(origin, physicalComputers)
    const keyFor = (id: string): string => `${origin.computerId}:${id}`
    const ticketById = new Map<string, QuiboSourcedTicket>()
    for (const ticket of origin.snapshot.tickets) {
      const item = { ...ticket, key: keyFor(ticket.id), source }
      const identity = itemIdentity(origin, ticket.id)
      ticketById.set(ticket.id, item)
      identityByTicket.set(item, identity)
      ticketEntries.push({ identity, item })
    }
    for (const approval of origin.snapshot.approvals) {
      coveredTickets.add(itemIdentity(origin, approval.ticketId))
      approvalEntries.push({
        identity: itemIdentity(origin, approval.id),
        item: {
          ...approval,
          key: keyFor(approval.id),
          source,
          ticket: ticketById.get(approval.ticketId) ?? null
        }
      })
    }
  }

  const tickets = dedupe(ticketEntries, (a, b) => Date.parse(a.updatedAt) > Date.parse(b.updatedAt))
  // Why: keep the copy the user can act on, since one computer's token may be read-only.
  const approvals = dedupe(approvalEntries, (a, b) => a.canDecide && !b.canDecide)
  const needsHumanTickets = tickets.filter(
    (ticket) => ticket.status === 'needs-approval' || ticket.status === 'needs-owner'
  )
  return {
    tickets,
    approvals,
    needsHumanTickets,
    gateTickets: needsHumanTickets.filter(
      (ticket) => !coveredTickets.has(identityByTicket.get(ticket) ?? '')
    )
  }
}

export function collectQuiboWorkItems(input: WorkItemsInput): QuiboWorkItems {
  return collectFromOrigins(listOrigins(input), input.physicalComputers)
}

/** How many rows the Needs you list shows for these items. */
export function countNeedsYou({ approvals, gateTickets }: QuiboWorkItems): number {
  return approvals.length + gateTickets.length
}

/** All Machines org summaries, with badges counted from the same items as the Needs you list. */
export function withFleetNeedsYouCounts(
  orgs: readonly QuiboOrgSummary[],
  input: WorkItemsInput
): QuiboOrgSummary[] {
  if (!input.allMachines || input.fleet.length === 0) {
    return [...orgs]
  }
  const otherOrgs = input.fleet.flatMap(({ computer, otherOrgSnapshots }) =>
    otherOrgSnapshots.map((snapshot) => ({ snapshot, computerId: computer.id }))
  )
  const items = collectFromOrigins(
    [...listOrigins({ ...input, orgName: undefined }), ...otherOrgs],
    input.physicalComputers
  )
  const counts = new Map<string, number>()
  for (const { source } of [...items.approvals, ...items.gateTickets]) {
    if (source) {
      counts.set(source.orgName, (counts.get(source.orgName) ?? 0) + 1)
    }
  }
  return orgs.map((org) => ({ ...org, needsYouCount: counts.get(org.name) ?? 0 }))
}

/**
 * The organisation as every computer reports it: `base` with the others' tickets, approvals and
 * claims, each once. Projects stay `base`'s, since only its computer knows their ids.
 */
export function mergeFleetSnapshot(
  base: QuiboOrgSnapshot,
  items: QuiboWorkItems,
  input: WorkItemsInput
): QuiboOrgSnapshot {
  const origins = listOrigins({ ...input, orgName: base.org.name })
  if (origins.length < 2) {
    return base
  }
  const claims = dedupe(
    origins.flatMap((origin) =>
      origin.snapshot.claims.map((claim) => ({
        identity: itemIdentity(origin, claim.ticketId),
        item: claim
      }))
    ),
    () => false
  )
  const tickets = [...items.tickets]
  const { running, waiting } = countEngineAgents(tickets, claims)
  return {
    ...base,
    org: {
      ...base.org,
      openTasksCount: tickets.filter(({ status }) => !CLOSED.has(status)).length,
      runningAgentsCount: running,
      waitingAgentsCount: waiting
    },
    tickets,
    approvals: [...items.approvals],
    claims
  }
}

/** The ticket Tasks launches by id; without one owning computer it has no source, so it is not acted on. */
export function taskLaunchTicket(
  items: QuiboWorkItems,
  ticketId: string
): QuiboSourcedTicket | null {
  const matches = items.tickets.filter((ticket) => ticket.id === ticketId)
  if (matches.length === 0) {
    return null
  }
  return matches.length === 1 ? matches[0] : { ...matches[0], source: null }
}
