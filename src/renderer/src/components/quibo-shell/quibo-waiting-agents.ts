import { engineTicketSlug } from '../../../../packages/quibo/src/workers/worker-list'
import type {
  QuiboMachineHealth,
  QuiboOrgSnapshot,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import { countEngineAgents, waitsForPerson } from '../../../../shared/quibo/waiting-agents'
import type { QuiboMachineOverview } from './quibo-shell-types'

export function waitingTicketIds(snapshot: QuiboOrgSnapshot | null): Set<string> {
  return new Set(
    (snapshot?.claims ?? [])
      .filter(({ status }) => waitsForPerson(status))
      .map(({ ticketId }) => ticketId)
  )
}

/** The workspace slugs of tickets whose agent waits, by the newest snapshot that lists each one. */
export function waitingTicketSlugs(
  snapshot: QuiboOrgSnapshot | null,
  fleet: readonly QuiboMachineOverview[]
): Set<string> {
  const snapshots = [
    ...fleet.flatMap((entry) => [entry.snapshot, ...entry.otherOrgSnapshots]),
    snapshot
  ].filter((entry) => entry !== null)
  const waiting = new Set<string>()
  for (const entry of snapshots.sort((a, b) => Date.parse(a.syncedAt) - Date.parse(b.syncedAt))) {
    const ids = waitingTicketIds(entry)
    for (const ticket of entry.tickets) {
      const slug = engineTicketSlug(ticket)
      if (ids.has(ticket.id)) {
        waiting.add(slug)
      } else {
        waiting.delete(slug)
      }
    }
  }
  return waiting
}

/** Hosts from before `waitingAgentsCount` count a waiting agent as running; their snapshot tells the two apart. */
export function withWaitingAgents(
  orgs: readonly QuiboOrgSummary[],
  snapshots: readonly (QuiboOrgSnapshot | null)[]
): QuiboOrgSummary[] {
  return orgs.map((org) => {
    const snapshot = snapshots.find((entry) => entry?.org.name === org.name)
    if (org.waitingAgentsCount !== undefined || !org.online || !snapshot?.online) {
      return org
    }
    const { running, waiting } = countEngineAgents(snapshot.tickets, snapshot.claims)
    return { ...org, runningAgentsCount: running, waitingAgentsCount: waiting }
  })
}

/** A host's health sums its organisations, so an older host's sum is made again from the corrected ones. */
export function withWaitingWorkers(
  health: QuiboMachineHealth | null,
  orgs: readonly QuiboOrgSummary[]
): QuiboMachineHealth | null {
  const waiting = orgs.reduce((sum, org) => sum + (org.waitingAgentsCount ?? 0), 0)
  return !health || health.workerSlotsWaiting !== undefined || waiting === 0
    ? health
    : {
        ...health,
        workerSlotsActive: orgs.reduce((sum, org) => sum + org.runningAgentsCount, 0),
        workerSlotsWaiting: waiting
      }
}
