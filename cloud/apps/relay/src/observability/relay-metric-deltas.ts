import type {
  HostPreAuthOutcome,
  HostPreAuthPath,
  RelayClientAcceptTimedStage
} from './relay-runtime-observer.js'

// Upper bounds in ms; the last bucket is unbounded. 450 is the step-5 t_preauth gate.
export const PRE_AUTH_BUCKET_BOUNDS_MS = [50, 100, 200, 300, 450, 700, 1_000, 2_000, 5_000] as const

export type PreAuthLatencyGroup = {
  samplesMs: number[]
  observed: number
  maxMs: number
  // Non-cumulative; one more slot than there are bounds, for the unbounded bucket.
  bucketCounts: number[]
}

export type PreAuthLatency = Record<
  HostPreAuthPath,
  Record<HostPreAuthOutcome, PreAuthLatencyGroup>
>

const emptyPreAuthLatencyGroup = (): PreAuthLatencyGroup => ({
  samplesMs: [],
  observed: 0,
  maxMs: 0,
  bucketCounts: Array.from({ length: PRE_AUTH_BUCKET_BOUNDS_MS.length + 1 }, () => 0)
})

const emptyPreAuthLatency = (): PreAuthLatency => {
  const byOutcome = (): Record<HostPreAuthOutcome, PreAuthLatencyGroup> => ({
    admitted: emptyPreAuthLatencyGroup(),
    refused: emptyPreAuthLatencyGroup(),
    abandoned: emptyPreAuthLatencyGroup()
  })
  return { beforeCheck: byOutcome(), db: byOutcome(), reserve: byOutcome() }
}

export type RelayMetricDeltas = {
  forwardedBytes: number
  authSuccesses: number
  authFailures: number
  reconnects: number
  sqlQueries: number
  sqlFailures: number
  sqlLatencyMsMax: number
  httpLatencyMsMax: number
  stickyAssignments: number
  stickyAssignmentRejections: number
  placementAssignments: number
  placementAssignmentRejections: number
  stickyRejectionsByReason: Record<string, number>
  placementRejectionsByReason: Record<string, number>
  drainReturnAssignments: number
  drainReturnDeferrals: number
  drainReturnRejectionsByReason: Record<string, number>
  drainReturnRetryAfterSecondsMax: number
  drainReturnRetryAfterSecondsSum: number
  drainReturnServiceMs: number[]
  stickyServiceMs: number[]
  stickySlotQueueWaitMs: number[]
  stickySlotPoolWaitMs: number[]
  stickySlotSqlMs: number[]
  stickySlotStatements: number[]
  stickySlotByConnection: Map<number, StickyConnectionStatements>
  stickySlotConnectionSamplesDropped: number
  stickyStatementMs: number[]
  stickyStatementsObserved: number
  assign503sByCause: Record<string, number>
  dbLockWaitSamples: number
  dbLockWaitersByKey: Record<string, number>
  requestedRegions: Record<string, number>
  selectedRegions: Record<string, number>
  regionFallbacks: Record<string, number>
  unavailableRegions: Record<string, number>
  controlClosesByCode: Record<string, number>
  postProofClosesByReason: Record<string, number>
  spliceClosesByTrigger: Record<string, number>
  clientAcceptsAbandonedByStage: Record<string, number>
  clientAcceptAbandonedMsMax: number
  clientAcceptTotalsMs: number[]
  clientAcceptStageSamplesMs: Record<RelayClientAcceptTimedStage, number[]>
  clientAcceptsByPhonePath: Record<string, number>
  phoneRejectionsByCode: Record<string, number>
  phoneAttachDeadlines: number
  phoneAcceptDatabaseErrors: number
  resumeConfirmFailuresByCode: Record<string, number>
  resumeRenewalFailures: number
  controlRttSamplesMs: number[]
  controlRttObserved: number
  controlRenewalLatenciesMs: number[]
  controlRenewalsByOutcome: Record<string, number>
  controlRenewalFlushLatenciesMs: number[]
  controlRenewalFlushRowsMax: number
  controlActivityRecoveries: number
  controlActivityRecoveryFailures: number
  hostHellosShed: number
  preAuthLatency: PreAuthLatency
}

type StickyConnectionStatements = {
  requests: number
  statements: number
  maxMs: number
  samplesMs: number[]
}

export const emptyDeltas = (): RelayMetricDeltas => ({
  forwardedBytes: 0,
  authSuccesses: 0,
  authFailures: 0,
  reconnects: 0,
  sqlQueries: 0,
  sqlFailures: 0,
  sqlLatencyMsMax: 0,
  httpLatencyMsMax: 0,
  stickyAssignments: 0,
  stickyAssignmentRejections: 0,
  placementAssignments: 0,
  placementAssignmentRejections: 0,
  stickyRejectionsByReason: {},
  placementRejectionsByReason: {},
  drainReturnAssignments: 0,
  drainReturnDeferrals: 0,
  drainReturnRejectionsByReason: {},
  drainReturnRetryAfterSecondsMax: 0,
  drainReturnRetryAfterSecondsSum: 0,
  drainReturnServiceMs: [],
  stickyServiceMs: [],
  stickySlotQueueWaitMs: [],
  stickySlotPoolWaitMs: [],
  stickySlotSqlMs: [],
  stickySlotStatements: [],
  stickySlotByConnection: new Map(),
  stickySlotConnectionSamplesDropped: 0,
  stickyStatementMs: [],
  stickyStatementsObserved: 0,
  assign503sByCause: {},
  dbLockWaitSamples: 0,
  dbLockWaitersByKey: {},
  requestedRegions: {},
  selectedRegions: {},
  regionFallbacks: {},
  unavailableRegions: {},
  controlClosesByCode: {},
  postProofClosesByReason: {},
  spliceClosesByTrigger: {},
  clientAcceptsAbandonedByStage: {},
  clientAcceptAbandonedMsMax: 0,
  clientAcceptTotalsMs: [],
  clientAcceptStageSamplesMs: {
    assignment: [],
    credential: [],
    activity: [],
    attach: [],
    basis: []
  },
  clientAcceptsByPhonePath: {},
  phoneRejectionsByCode: {},
  phoneAttachDeadlines: 0,
  phoneAcceptDatabaseErrors: 0,
  resumeConfirmFailuresByCode: {},
  resumeRenewalFailures: 0,
  controlRttSamplesMs: [],
  controlRttObserved: 0,
  controlRenewalLatenciesMs: [],
  controlRenewalsByOutcome: {},
  controlRenewalFlushLatenciesMs: [],
  controlRenewalFlushRowsMax: 0,
  controlActivityRecoveries: 0,
  controlActivityRecoveryFailures: 0,
  hostHellosShed: 0,
  preAuthLatency: emptyPreAuthLatency()
})
