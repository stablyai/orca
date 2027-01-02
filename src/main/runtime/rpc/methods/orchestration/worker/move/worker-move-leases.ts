import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { readServerLease } from '../../../../../orchestration/db/federation/federation-lease-store'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type {
  FederationDispatchLease,
  FederationLeaseResolution
} from '#shared/orchestration/federation/federation-lease-contract'
import type { FederationLeaseMonitor } from '../../../../../orchestration/federation/lease/federation-lease-monitor'

// The liveness side's lease monitor (`getFederationLeases`), typed by its own contract.

export type LeaseResolution = FederationLeaseResolution
export type DispatchLease = FederationDispatchLease
export type FederationLeases = Pick<
  FederationLeaseMonitor,
  'resolve' | 'subscribe' | 'getDispatchLease' | 'list'
>

/** The runtime as move and resume see it: the lease monitor when this build has one. */
export type LeaseHost = {
  parts: { orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'> }
} & {
  readonly parts?: { readonly orchestration?: { getFederationLeases?: () => FederationLeases } }
}

export function federationLeases(runtime: LeaseHost): FederationLeases | null {
  return runtime.parts?.orchestration?.getFederationLeases?.() ?? null
}

/** The recreated-pod fence records the incarnation that proved the old worker gone. */
export function canResumeOnSource(
  runtime: LeaseHost,
  dispatchId: string,
  environmentId: string
): boolean {
  const dispatch = federationLeases(runtime)?.getDispatchLease(dispatchId)
  if (
    dispatch?.environmentId !== environmentId ||
    dispatch.state !== 'lost' ||
    dispatch.reason !== 'pool_pod_recreated' ||
    dispatch.hostIncarnation === null
  ) {
    return false
  }
  const server = readServerLease(runtime.parts.orchestration.getOrchestrationDb(), environmentId)
  return server?.state === 'live' && server.hostIncarnation === dispatch.hostIncarnation
}

export type LeaseEventKind =
  | 'dispatch_lost'
  | 'dispatch_restarted'
  | 'dispatch_recovered'
  | 'dispatch_zombie_seen'

/** The fields of a dispatch lease event a resume acts on; the rest is read from this Orca's rows. */
export type DispatchLeaseEvent = {
  kind: LeaseEventKind
  dispatchId: string
  taskId: string
  environmentId: string
}

const DispatchEvent = lazyZodSchema(() =>
  z.object({
    kind: z.enum([
      'dispatch_lost',
      'dispatch_restarted',
      'dispatch_recovered',
      'dispatch_zombie_seen'
    ]),
    lease: z.object({
      dispatchId: z.string().min(1),
      taskId: z.string().min(1),
      environmentId: z.string().min(1)
    })
  })
)

/** Reads a lease event about one dispatch; anything else (server events) is null. */
export function readDispatchLeaseEvent(event: unknown): DispatchLeaseEvent | null {
  const parsed = DispatchEvent.safeParse(event)
  return parsed.success ? { kind: parsed.data.kind, ...parsed.data.lease } : null
}

/**
 * Takes or settles a Dispatch's lease for a move. True when it holds: the lease was taken, or the
 * Dispatch has no lease to take (never leased, or a build without lease monitoring).
 */
export function claimLease(
  leases: FederationLeases | null,
  dispatchId: string,
  resolution: LeaseResolution,
  movingOperationId?: string
): boolean {
  const lease = leases?.getDispatchLease(dispatchId)
  if (!leases || !lease) {
    return true
  }
  // A move sent again after it failed already holds the lease under its own operation.
  if (resolution.kind === 'moving' && movingOperationOf(lease) === resolution.operationId) {
    return true
  }
  return leases.resolve(dispatchId, resolution, movingOperationId ? { movingOperationId } : {})
}

// Seal refusals that leave the worker running for certain; a timeout may have sealed it after all.
const SEAL_REFUSED = new Set(['worker_busy', 'worker_not_movable', 'remote_link_closed'])

/**
 * Gives back a lease a move took but never used: the seal was refused (the worker was in a turn,
 * or its link was closed), so it still runs where it was and the lease goes back to live. Without
 * this the next move, a new operation, finds the lease held and is refused. Other failures keep
 * the claim for lease-resolve.
 */
export function releaseUnusedMoveLease(
  leases: FederationLeases | null,
  dispatchId: string,
  operationId: string,
  at: string,
  error: unknown
): boolean {
  if (!(error instanceof OrchestrationError) || !SEAL_REFUSED.has(error.code)) {
    return false
  }
  const lease = leases?.getDispatchLease(dispatchId)
  if (!leases || !lease || movingOperationOf(lease) !== operationId) {
    return false
  }
  return leases.resolve(dispatchId, { kind: 'resumed', at }, { movingOperationId: operationId })
}

/** A failed move gives back the lease it took when the worker still runs, or nothing started. */
export function releaseFailedMoveLease(
  leases: FederationLeases | null,
  dispatchId: string,
  operationId: string,
  at: string,
  error: unknown,
  state: { kind: 'moving' | 'resuming'; unsealed: boolean; starting: boolean }
): void {
  // Seal refused, so it still runs there: the lease goes back for the next (or queued) move.
  if (state.unsealed && state.kind === 'moving') {
    releaseUnusedMoveLease(leases, dispatchId, operationId, at, error)
  }
  if (state.kind === 'resuming' && !state.starting) {
    releaseUnstartedResumeLease(leases, dispatchId, operationId, at)
  }
}

/**
 * Gives back a lease a resume of a lost worker took when nothing started on a target (no archived
 * turn reachable, no project there): the lease is watched again, so the next try or the host's
 * return settles it instead of leaving it held as moving.
 */
export function releaseUnstartedResumeLease(
  leases: FederationLeases | null,
  dispatchId: string,
  operationId: string,
  at: string
): boolean {
  const lease = leases?.getDispatchLease(dispatchId)
  if (!leases || !lease || movingOperationOf(lease) !== operationId) {
    return false
  }
  return leases.resolve(dispatchId, { kind: 'resumed', at }, { movingOperationId: operationId })
}

const MovingResolution = lazyZodSchema(() =>
  z.object({ kind: z.literal('moving'), operationId: z.string() })
)

/** The operation holding a lease as `moving`, if one is. */
export function movingOperationOf(lease: DispatchLease): string | null {
  const parsed = MovingResolution.safeParse(lease.resolution)
  return parsed.success ? parsed.data.operationId : null
}

/** A host that went away (asleep, silent laptop) or fell silent (suspect) with its active work. */
export type ServerAwayEvent = {
  environmentId: string
  /** null while only suspect. */
  awayReason: string | null
  suspect: boolean
  /** Names one silence: its last answer, kept from suspect into away. */
  episode: string
  dispatchIds: string[]
}

// Away for these reasons past this grace, the Run is told to recover its worker; a suspended pool resumes in place.
const AWAY_GRACE_MS: ReadonlyMap<string, number> = new Map([
  ['notice', 0],
  ['laptop_silent', 120_000]
])
// Silent past this, a host with no away reason (a joined or paired server) gets the same notice.
const SUSPECT_GRACE_MS = 120_000

/** How long after this event the Run is told its worker waits on a silent host; undefined: never. */
export function awayNoticeGraceMs(away: ServerAwayEvent): number | undefined {
  return away.suspect ? SUSPECT_GRACE_MS : AWAY_GRACE_MS.get(away.awayReason ?? '')
}

const AwayEvent = lazyZodSchema(() =>
  z.object({
    kind: z.enum(['server_away', 'server_suspect']),
    lease: z.object({
      environmentId: z.string().min(1),
      awayReason: z.string().nullable().optional(),
      lastSeenAt: z.string().nullable().optional()
    }),
    dispatchIds: z.array(z.string()).optional()
  })
)

export function readServerAwayEvent(event: unknown): ServerAwayEvent | null {
  const parsed = AwayEvent.safeParse(event)
  return parsed.success
    ? {
        environmentId: parsed.data.lease.environmentId,
        awayReason:
          parsed.data.kind === 'server_suspect' ? null : (parsed.data.lease.awayReason ?? null),
        suspect: parsed.data.kind === 'server_suspect',
        episode: parsed.data.lease.lastSeenAt ?? 'unseen',
        dispatchIds: parsed.data.dispatchIds ?? []
      }
    : null
}

const WokeEvent = lazyZodSchema(() =>
  z.object({
    kind: z.literal('server_woke'),
    lease: z.object({
      environmentId: z.string().min(1),
      wakeHolds: z.array(z.object({ dispatchId: z.string(), wokeAt: z.string() })).optional()
    }),
    dispatchIds: z.array(z.string()).optional()
  })
)

/** A host that woke with its agents frozen until the coordinator answers each one. */
export function readServerWokeEvent(
  event: unknown
): { environmentId: string; dispatchIds: string[]; wokeAt: Map<string, string> } | null {
  const parsed = WokeEvent.safeParse(event)
  if (!parsed.success) {
    return null
  }
  const holds = parsed.data.lease.wakeHolds ?? []
  return {
    environmentId: parsed.data.lease.environmentId,
    dispatchIds: parsed.data.dispatchIds ?? [],
    wokeAt: new Map(holds.map((hold) => [hold.dispatchId, hold.wokeAt]))
  }
}
