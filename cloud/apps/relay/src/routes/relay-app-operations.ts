import type {
  IdleRegionalRehomeRequest,
  IdleRegionalRehomeResult
} from '@orca-cloud/relay-contract/idle-regional-rehome'
import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import type { RelayAdminIdentity } from '../authentication/admin-token-verifier.js'
import type { RelayAssignmentStore } from '../assignment/assignment-store.js'
import type { ReserveAssignment } from '../assignment/reserve-placement/reserve-assignment.js'
import type {
  DemoteRequest,
  ReserveOutcome,
  ReserveRequest
} from '../cell/reservations/cell-reserve-contract.js'
import type { CellSeatFeedPage } from '../cell/seats/cell-seat-log.js'
import type { CellFlags } from '../cell/control-flags/cell-flags.js'
import type { AppliedControlFlags } from '../cell/control-flags/relay-control-flag-channel.js'
import type { RelayCredentialStore } from '../credentials/credential-store.js'
import type { EdgeAssignments } from '../edge-relay.js'
import type { AssignmentAdmissionRejection } from '../assignment/public-admission/public-assignment-admission.js'
import type { RelayLocalReadinessVerdict } from '../process-lifecycle/relay-local-readiness.js'
import type {
  ShadowCompareDatabaseAnswer,
  ShadowCompareRoute
} from '../cell/seats/shadow-directory-compare.js'
import type { ShadowSeatDirectory } from '../cell/seats/shadow-seat-directory.js'
import type { RelayReadinessDependency } from '../process-lifecycle/relay-readiness.js'
import type {
  AssignmentAdmissionLane,
  AssignmentAdmissionOutcome,
  AssignmentUnavailableCause,
  RegionalRehomeSafetySnapshot,
  RelayRuntimeCounts
} from '../observability/relay-runtime-observer.js'
import type { RelayJWKSet } from '../authentication/stale-if-error-jwks.js'
import type { StickySlotSample } from '../database/sticky-slot-statements.js'

export type RelayAppEnv = {
  Variables: {
    adminIdentity?: RelayAdminIdentity
  }
}

export type RelayAppOperations = {
  store: RelayCredentialStore
  assignments: RelayAssignmentStore
  drain: (graceMs: number, options?: { paceWindowMs?: number }) => void
  idleRehome?: (
    input: IdleRegionalRehomeRequest & {
      cohortPercent: number
      directorSafety: RegionalRehomeSafetySnapshot
    }
  ) => Promise<IdleRegionalRehomeResult>
  drainHost?: (input: {
    attemptId: string
    userId: string
    relayHostId: string
    sourceAssignmentEpoch: number
    sourceCellIncarnation: string
    graceMs: number
  }) =>
    | 'accepted'
    | 'already-accepted'
    | 'host-not-connected'
    | Promise<'accepted' | 'already-accepted' | 'host-not-connected'>
  regionalRehomeIdentityToken?: (audience: string) => Promise<string>
  regionalRehomeFetch?: typeof fetch
  regionalRehomeTrustProbeHostExists?: (input: { userId: string; relayHostId: string }) => boolean
  cellIncarnation?: string
  cellSeatFeed?: (sinceSeq: number | null) => CellSeatFeedPage
  cellFlags?: () => AppliedControlFlags<CellFlags>
  // Reserve placement on directors; absent keeps today's path for every request.
  reservePlacement?: ReserveAssignment
  // Relay edge on directors; absent (no edge URL) keeps today's path for every request.
  edgeAssignments?: EdgeAssignments
  cellReserve?: (request: ReserveRequest) => ReserveOutcome[]
  cellDemote?: (request: DemoteRequest) => string
  cellReserverPoll?: () => void
  cellAdmitModeEffective?: () => 'db' | 'reserve'
  cellAdmitModeRaw?: () => 'db' | 'reserve'
  cellPhonePathEffective?: () => 'db' | 'memory'
  cellReserveCounts?: () => {
    bookings: number
    intake: { perSec: number; burst: number; tokens: number }
  } | null
  cellPlacementCeiling?: number
  isDraining?: () => boolean
  regionalRehomeSafetySnapshot?: () => RegionalRehomeSafetySnapshot
  runtimeCounts?: () => RelayRuntimeCounts
  ready: () => Promise<boolean>
  readinessDegradation?: () => RelayReadinessDependency[]
  // Both only on cells; the switch is the per-cell `readinessLocal` flag, off by default.
  readinessLocal?: () => boolean
  localReadiness?: () => RelayLocalReadinessVerdict
  relayJwks?: RelayJWKSet
  recordAssignmentAdmission?: (outcome: AssignmentAdmissionOutcome) => void
  recordAssignmentRejectionReason?: (
    lane: AssignmentAdmissionLane,
    reason: AssignmentAdmissionRejection
  ) => void
  recordDrainReturnRetryAfter?: (seconds: number) => void
  recordAdmissionServiceMs?: (lane: 'sticky' | 'drain-return', durationMs: number) => void
  recordStickySlot?: (sample: StickySlotSample) => void
  recordAssignmentUnavailable?: (cause: AssignmentUnavailableCause) => void
  recordRegionRequest?: (region: RelayRegion | undefined) => void
  // Shadow seat directory; absent unless the director polls seat feeds.
  shadowSeats?: ShadowSeatDirectory
  compareShadowSeats?: (
    route: ShadowCompareRoute,
    identity: { userId: string; relayHostId: string },
    answer: ShadowCompareDatabaseAnswer
  ) => void
  recordRegionSelection?: (input: {
    targetRegion: RelayRegion
    selectedRegion?: RelayRegion
    fallback: boolean
  }) => void
}
