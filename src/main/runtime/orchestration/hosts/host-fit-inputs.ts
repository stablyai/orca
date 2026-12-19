import { onDemandPodHosts } from '../worker-join/pool-manager/pool-manager-hosts'
import type { OrchestrationDb } from '../db/orchestration-db'
import { listRecordedNeeds, readResourcePolicy } from '../db/hosts/host-work-needs-store'
import { listActiveHostWork } from '../db/hosts/host-load'
import { activeHostWork, hostRepoKey, linkedCheckout } from '../db/hosts/host-repo-store'
import { listPoolMembers } from '../db/hosts/host-pool-store'
import type { PlacementCandidate } from '../../../../shared/orchestration/hosts/host-placement'
import type { HostFit } from '../../../../shared/orchestration/hosts/host-resource-fit'
import {
  UNRECORDED_WORK_NEEDS,
  type HostCommitments
} from '../../../../shared/orchestration/hosts/host-resources-contract'
import { hostHolds } from './host-placement-holds'

/** What the work is for, so hosts that already hold its repo or project rank first. */
export type WorkLocality = {
  /** The host repo the start names (--repo). */
  hostRepo?: string | null
  /** The caller's workspace a new-child start grows from. */
  callerWorktree?: string | null
}

// Memory a just-started agent has not grown into yet: work placed this soon before a report is
// counted as not shown in it.
const UNSEEN_GRACE_MS = 2 * 60_000

/** The work running on the host (see listActiveHostWork), each with the needs recorded for it. */
function activeWorkWithNeeds(db: OrchestrationDb, environmentId: string) {
  const recorded = listRecordedNeeds(db, environmentId)
  const byKey = new Map(recorded.map((r) => [r.requestKey, r]))
  const byDispatch = new Map(recorded.flatMap((r) => (r.dispatchId ? [[r.dispatchId, r]] : [])))
  return listActiveHostWork(db, environmentId).map((work) => ({
    work,
    needs:
      (work.requestKey ? byKey.get(work.requestKey) : undefined) ??
      (work.dispatchId ? byDispatch.get(work.dispatchId) : undefined)
  }))
}

/** What this coordinator's work holds on the host, and how many of its starts are unconfirmed. */
function commitmentsFor(
  db: OrchestrationDb,
  host: PlacementCandidate,
  observedAt: string | null
): { commitments: HostCommitments; unconfirmedStarts: number } {
  const seenBefore = observedAt ? Date.parse(observedAt) - UNSEEN_GRACE_MS : Infinity
  const counted = new Set<string>()
  let committedRamMib = 0
  let committedDiskMib = 0
  let committedCpu = 0
  let unseenRamMib = 0
  let unseenDiskMib = 0
  let unseenCpu = 0
  let unconfirmedStarts = 0
  // The same list the host's load counts, so every running piece counts once by its needs.
  for (const { work, needs } of activeWorkWithNeeds(db, host.environmentId)) {
    unconfirmedStarts += work.unconfirmed ? 1 : 0
    if (needs && counted.has(needs.requestKey)) {
      continue
    }
    if (needs) {
      counted.add(needs.requestKey)
    }
    // Work placed before needs were recorded counts at the agent default, as already reported.
    committedRamMib += needs?.ramMib ?? UNRECORDED_WORK_NEEDS.ramMib
    committedDiskMib += needs?.diskMib ?? UNRECORDED_WORK_NEEDS.diskMib
    committedCpu += needs?.cpu ?? UNRECORDED_WORK_NEEDS.cpu
    if (needs && !(Date.parse(needs.placedAt) < seenBefore)) {
      unseenRamMib += needs.ramMib
      unseenDiskMib += needs.diskMib
      unseenCpu += needs.cpu
    }
  }
  for (const hold of hostHolds(host.environmentId)) {
    // A start still in flight whose work is already listed above counts once.
    if (!hold.needs || (hold.key !== undefined && counted.has(hold.key))) {
      continue
    }
    committedRamMib += hold.needs.ramMib
    committedDiskMib += hold.needs.diskMib
    committedCpu += hold.needs.cpu
    unseenRamMib += hold.needs.ramMib
    unseenDiskMib += hold.needs.diskMib
    unseenCpu += hold.needs.cpu
  }
  return {
    commitments: {
      committedRamMib,
      committedDiskMib,
      committedCpu,
      unseenRamMib,
      unseenDiskMib,
      unseenCpu
    },
    unconfirmedStarts
  }
}

function localityOf(
  db: OrchestrationDb,
  host: PlacementCandidate,
  work: WorkLocality
): { locality: number; note: string | null } {
  const notes: string[] = []
  let locality = 0
  const repo = work.hostRepo ? hostRepoKey(work.hostRepo) : null
  if (repo && linkedCheckout(db, host.environmentId, repo)) {
    locality += 2
    notes.push(`has ${repo} checked out`)
  }
  const projectWork = activeHostWork(db, host.environmentId).filter(
    (w) =>
      (repo !== null && w.hostRepo !== null && hostRepoKey(w.hostRepo) === repo) ||
      (!!work.callerWorktree && w.callerWorktree === work.callerWorktree)
  ).length
  if (projectWork > 0) {
    locality += 1
    notes.push(`runs ${projectWork} of the project's workers`)
  }
  if (host.facts?.resources?.pnpmStore) {
    locality += 1
    notes.push('warm pnpm store')
  }
  return { locality, note: notes.length > 0 ? notes.join(', ') : null }
}

/**
 * Adds what §8.9 scoring reads to each host: its reported resources, the owner's reserve and disk
 * floor, the needs of this coordinator's work there (recorded, in flight, or defaulted), the work's
 * locality, and its cost (fixed before elastic). Holds are counted by their needs here, so call it
 * before withInFlight adds them to the load.
 */
export function withHostFits(
  db: OrchestrationDb,
  hosts: readonly PlacementCandidate[],
  work: WorkLocality
): PlacementCandidate[] {
  const elastic = new Set([
    ...listPoolMembers(db).flatMap((m) => (m.environmentId ? [m.environmentId] : [])),
    ...onDemandPodHosts(db)
  ])
  return hosts.map((host) => {
    const { locality, note } = localityOf(db, host, work)
    const held = commitmentsFor(db, host, host.facts?.observedAt ?? null)
    const fit: HostFit = {
      resources: host.facts?.resources ?? null,
      reportedAt: host.facts?.observedAt ?? null,
      // A pool member is sized for its work: its own server's RAM is part of that size.
      dedicated: elastic.has(host.environmentId),
      cpuByRequests: elastic.has(host.environmentId) || host.hostClass === 'ephemeral',
      policy: readResourcePolicy(db, host.environmentId),
      commitments: held.commitments,
      unconfirmedStarts: held.unconfirmedStarts,
      locality,
      localityNote: note,
      costRank: elastic.has(host.environmentId) || host.hostClass === 'ephemeral' ? 1 : 0
    }
    return { ...host, fit }
  })
}

/**
 * The hosts with the starts still in flight to them counted as their load. A start whose work the
 * host already lists (e.g. its reserved remote placement) counts once, or a host reads as over its cap.
 */
export function withInFlight(
  db: OrchestrationDb,
  hosts: readonly PlacementCandidate[]
): PlacementCandidate[] {
  return hosts.map((host) => {
    const listed = new Set(
      activeWorkWithNeeds(db, host.environmentId).flatMap(({ work, needs }) => [
        work.requestKey,
        needs?.requestKey
      ])
    )
    const held = hostHolds(host.environmentId).filter(
      (hold) => hold.key === undefined || !listed.has(hold.key)
    ).length
    return { ...host, load: host.load + held }
  })
}
