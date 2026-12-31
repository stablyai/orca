import type { createRelayApp } from './app.js'
import type { RelayAssignmentStore } from './assignment/assignment-store.js'
import { combineRegionalRehomeSafety } from './assignment/regional-rehome/regional-rehome-safety.js'
import type { CellReserveMode } from './cell/reservations/cell-reserve-mode.js'
import type { HostSessionRegistry } from './connections/host-session-registry.js'
import type { RegionalRehomeSafetySnapshot } from './observability/relay-runtime-observer.js'
import type { RelayObservability } from './observability/relay-observability.js'

type RelayAppOperations = Parameters<typeof createRelayApp>[1]

export function regionalRehomeOperations(input: {
  sessions: HostSessionRegistry
  assignments: RelayAssignmentStore
  runtimeSafety: () => RegionalRehomeSafetySnapshot
  now?: () => number
}) {
  const { sessions, assignments, runtimeSafety } = input
  const now = input.now ?? Date.now
  return {
    idleRehome: (request) => {
      const at = now()
      const { observedAt } = request.directorSafety
      if (observedAt > at || at - observedAt > 60_000) {
        return Promise.resolve({ outcome: 'deferred', reason: 'director-safety-stale' })
      }
      return sessions.idleRehome(
        request,
        () =>
          assignments.commitIdleRegionalRehome(
            request,
            combineRegionalRehomeSafety(request.directorSafety, runtimeSafety()),
            request.cohortPercent
          ),
        () => assignments.reconcileIdleRegionalRehome(request)
      )
    },
    regionalRehomeTrustProbeHostExists: (host) => sessions.get(host) !== null,
    regionalRehomeSafetySnapshot: runtimeSafety
  } satisfies Partial<RelayAppOperations>
}

export function cellReserveOperations(sessions: HostSessionRegistry, reserve: CellReserveMode) {
  return {
    cellReserve: (request) => sessions.reserve(request),
    cellReserverPoll: () => reserve.deadMan.contact(),
    // Report reserve until every memory control has a lease; flag workflow must wait before recording db and resuming sweeps.
    cellAdmitModeRaw: reserve.admitMode,
    cellAdmitModeEffective: () =>
      reserve.admitMode() === 'reserve' || sessions.reregistrationPending() > 0 ? 'reserve' : 'db',
    cellPhonePathEffective: () => sessions.phonePathEffective(),
    cellDemote: (request) => sessions.demote(request),
    cellReserveCounts: () => sessions.reserveCounts(),
    cellPlacementCeiling: reserve.placementCeiling
  } satisfies Partial<RelayAppOperations>
}

export function admissionRecorders(observability: RelayObservability) {
  return {
    recordAssignmentAdmission: (outcome) => observability.recordAssignmentAdmission(outcome),
    recordAssignmentRejectionReason: (lane, reason) =>
      observability.recordAssignmentRejectionReason(lane, reason),
    recordDrainReturnRetryAfter: (seconds) => observability.recordDrainReturnRetryAfter(seconds),
    recordAdmissionServiceMs: (lane, durationMs) =>
      observability.recordAdmissionServiceMs(lane, durationMs),
    recordStickySlot: (sample) => observability.recordStickySlot(sample),
    recordAssignmentUnavailable: (cause) => observability.recordAssignmentUnavailable(cause),
    recordRegionRequest: (region) => observability.recordRegionRequest(region),
    recordRegionSelection: (input) => observability.recordRegionSelection(input)
  } satisfies Partial<RelayAppOperations>
}
