import type {
  QuiboApprovalItem,
  QuiboEngineTicket,
  QuiboOrgSnapshot
} from '../../../../shared/quibo/control-room-types'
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
        // Why: a computer without the selected organisation reports another one.
        orgName: snapshot.org.name
      }
    : null
}

export function collectQuiboWorkItems({
  allMachines,
  fleet,
  loaded,
  physicalComputers
}: {
  allMachines: boolean
  fleet: readonly QuiboMachineOverview[]
  loaded: QuiboLoadedSnapshot | null
  physicalComputers: readonly QuiboComputerOption[]
}): QuiboWorkItems {
  const origins: SnapshotOrigin[] =
    // Until a machine's snapshot arrives, the selected computer's own snapshot is the best known.
    allMachines && fleet.some((entry) => entry.snapshot)
      ? fleet.flatMap(({ snapshot, computer, health }) =>
          snapshot ? [{ snapshot, computerId: computer.id, hostname: health?.hostname }] : []
        )
      : loaded
        ? [loaded]
        : []

  const perOrigin = origins.map((origin) => {
    const source = sourceOf(origin, physicalComputers)
    const keyFor = (id: string): string => `${origin.computerId}:${id}`
    const tickets = origin.snapshot.tickets.map((ticket) => ({
      ...ticket,
      key: keyFor(ticket.id),
      source
    }))
    const approvals = origin.snapshot.approvals.map((approval) => ({
      ...approval,
      key: keyFor(approval.id),
      source,
      ticket: tickets.find((ticket) => ticket.id === approval.ticketId) ?? null
    }))
    const needsHumanTickets = tickets.filter(
      (ticket) => ticket.status === 'needs-approval' || ticket.status === 'needs-owner'
    )
    const approvalTicketIds = new Set(approvals.map((approval) => approval.ticketId))
    return {
      tickets,
      approvals,
      needsHumanTickets,
      gateTickets: needsHumanTickets.filter((ticket) => !approvalTicketIds.has(ticket.id))
    }
  })

  return {
    tickets: perOrigin.flatMap((o) => o.tickets),
    approvals: perOrigin.flatMap((o) => o.approvals),
    needsHumanTickets: perOrigin.flatMap((o) => o.needsHumanTickets),
    gateTickets: perOrigin.flatMap((o) => o.gateTickets)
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

/** Tasks marks busy by ticket id, the work-item actions by key. */
export function busyTaskId(items: QuiboWorkItems, busyKey: string | null): string | null {
  return items.tickets.find((ticket) => ticket.key === busyKey)?.id ?? busyKey
}

export function launchTaskById(
  items: QuiboWorkItems,
  ticketId: string,
  launch: (ticket: QuiboSourcedTicket) => Promise<unknown>
): void {
  const ticket = taskLaunchTicket(items, ticketId)
  if (ticket) {
    void launch(ticket)
  }
}
