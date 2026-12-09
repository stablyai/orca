import { createHash } from 'node:crypto'
import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract'
import { mayNormallyReassign } from '@orca-cloud/relay-contract/assignment-invariants'
import { RELAY_DEFAULT_REGION, RelayRegionSchema, type RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import type { RelayAssignment } from './assignment/assignment-store.js'
import { lockedSelector, registerExistingOnlyCell, requireSelectorMatchesAdmission } from './cell-admission-selector.js'
import type { RelayDatabase, SqlRow } from './database.js'
import { fenceEdge } from './edge-relay-fence.js'
import { z } from 'zod'
import {
  EDGE_ADMIN_LOCKED_TIMEOUT_MS,
  EdgeAdminUnavailableError,
  edgeLocationHint,
  type EdgeAdmin,
  type EdgeAssignBody,
  type EdgeAssignResult,
  type EdgeDeviceRow
} from './edge-admin-client.js'
import {
  EDGE_CONTROL_DEFAULTS,
  edgeAnyRegionRolloutPermille,
  edgeCohortByHost,
  edgeCountryExcluded,
  edgeFrontDoorListsHost,
  edgeFrontDoorRampAdmits,
  edgeRegionRolloutPermille,
  edgeRolloutPermille,
  type EdgeControlFlags,
  type EdgeFrontDoorRampPosition
} from './edge-relay-control.js'
import { EdgeRegionCountryTally } from './edge-region-country-log.js'
import {
  RegionlessDrainCohortCounters,
  RegionlessGeneralCohortCounters,
  StickyVerifyCounters
} from './edge-sticky-verify-counters.js'
import { hashCredential } from './credential-store.js'
import type { IpCountryLookup } from './ip-country.js'

// Hosts the director has moved to the relay edge carry this cell id on their assignment row. The
// relay_cells row exists only so cells resolve the row (a phone of a moved host gets WRONG_CELL,
// never HOST_OFFLINE) and so the admission selector carries it as existing-only. It is never
// enabled, has no capacity, no runtime row, no fence and is never a reserve cell.
export const EDGE_CELL_ID = 'edge'
// Phone credentials the edge just refused, per host and token hash: retries within this window are
// answered from memory, so 401 traffic cannot turn into edge calls one for one.
export const EDGE_VERIFY_NEGATIVE_TTL_MS = 60_000
const EDGE_VERIFY_NEGATIVE_MAX = 4_096
// A host's edge object (HostRelay) is keyed by relayHostId alone and holds one account's
// assignment. A machine that signs into a second account moves that account onto the same object
// at a newer epoch; back on the first account, its row still names the edge at the older epoch,
// which the edge refuses (4409) at every dial. A sticky ask checks for that (displacedBy) only
// when the row's own last ask is this recent: a stuck desktop re-asks within seconds, while a
// healthy one asks at connect and at its hourly region refresh. So the common sticky ask reads
// nothing more, and a stuck host is reclaimed at its next re-ask.
export const EDGE_DISPLACED_CHECK_WINDOW_MS = 5 * 60_000
// The check reads relay_edge_host_regions by relay_host_id, which has no index of its own, under the
// row lock: at most this many per second per director (a reconnect storm re-asks within the
// window), so it can never become a burst on the pool. An ask over the budget is answered as today
// and is checked at a later re-ask; a stuck desktop re-asks within seconds. 10 per director held the
// scans near the full budget (about 10 sticky asks per second per director) and cost about 9 points
// of Cloud SQL CPU; reclaims had fallen to a few per minute. At 2 an in-window ask is checked about
// one time in five (first come in each second), so a stuck host is reclaimed within tens of seconds
// of re-asks, small beside EDGE_DISPLACER_LIVE_MS. Raise it only with an index on relay_host_id
// built out of band first.
export const EDGE_DISPLACED_CHECKS_PER_SECOND = 2
// Another account that asked this recently: the machine has only just switched (relayHostId derives
// from the install's keypair and the desktop holds a single-instance lock, so two accounts are not
// live on one host id at once). Waiting this long avoids reclaiming in the instant of a switch, and
// any rare overlap can at worst swap the object once per this window. Answer as today meanwhile.
export const EDGE_DISPLACER_LIVE_MS = 2 * 60_000
// ORCA_RELAY_EDGE_STICKY_VERIFY=1 (stickyVerify): the sticky check asks the edge itself
// (verifyStickyOnEdge) instead of comparing Postgres epochs across accounts, which misses a
// displacer whose row left the edge, has no region record, or never committed the epoch the edge
// holds (#48050). Edge admin calls (a check makes one or two), not Postgres reads: at most this
// many calls per second per director.
export const EDGE_STICKY_VERIFY_PER_SECOND = 5
// Verify pushes in flight per director, apart from the locked-call slots real moves use, so a slow
// edge cannot starve moves. One over the cap is skipped (budget_skip) and checked at a later re-ask.
export const EDGE_STICKY_VERIFY_CONCURRENCY = 2
// Another account recorded on the edge for this host that asked this recently may still be
// connected (a connected desktop asks about hourly): its hold is left alone, as today, so two
// accounts live on one host id never wipe each other back and forth. A holder this check cannot see
// is reclaimable: its row left the edge, or it has no region record (a keep-only ask writes none, so
// that holder may still be connected; it then takes the object back at its own next re-ask).
export const EDGE_STICKY_HOLDER_LIVE_MS = 3 * 60 * 60_000
// A host the edge just verified ('unchanged') is not pushed again for this long.
export const EDGE_STICKY_VERIFIED_TTL_MS = 2 * 60_000
const EDGE_STICKY_VERIFIED_MAX = 4_096
// relay-edge object-store.ts EXPORT_FREEZE_MS: an export freezes the object this long. A host this
// director exported within it may be mid-leave, and a same-epoch push would lift that freeze.
export const EDGE_EXPORT_FREEZE_MS = 30_000

// The sticky check's reading of the edge, for the row's epoch it was made at. 'wipe': the object is
// empty or this account's own leftover behind the row, so it is reclaimed with a wipe at once.
// 'held': another placement holds it, at any epoch: reclaimed unless that holder may be live.
type StickyVerdict = { epoch: number; kind: 'wipe' | 'held'; floor: number }

export type EdgeRelayConfig = {
  cellUrl: string
  // Front doors director/edge.json may map hosts to (ORCA_RELAY_EDGE_FRONT_DOOR_URLS). Absent: none,
  // and every edge answer is cellUrl exactly as before front doors existed.
  frontDoorUrls?: ReadonlySet<string>
  // Present: phase 2 (host data in the edge's objects); director → edge admin calls use it.
  adminSigningKey?: Uint8Array
  // Share of hosts (by hash of relayHostId) in the edge cohort, 0-100: the boot default, which a
  // runtime rolloutPermille replaces.
  rolloutPercent: number
  // Runtime control (director/edge.json), read on every call; absent means the defaults.
  control?: () => EdgeControlFlags
  allowHosts: ReadonlySet<string>
  // Accounts (relay token `sub`) whose hosts all join, e.g. the team's own accounts.
  allowUsers?: ReadonlySet<string>
  denyHosts: ReadonlySet<string>
  // Regions whose hosts may join the cohort, by the region the host asked for.
  regions: ReadonlySet<RelayRegion>
  // Offline IP → country (ORCA_RELAY_IP_COUNTRY_DB); absent: every ask's country is unknown.
  ipCountry?: IpCountryLookup
  // ORCA_RELAY_IP_COUNTRY_TRUSTED_PROXY_ADDRESSES (canonical): a last X-Forwarded-For entry in it is
  // our load balancer, skipped before the lookup (requestCountry). Absent: the last entry, as before.
  ipCountryTrustedProxies?: ReadonlySet<string>
  // How long the edge's export must keep failing (unavailable) before a leaving host is placed
  // without it; default EDGE_EXPORT_SKIP_AFTER_MS, 0 skips on the first failure.
  exportSkipAfterMs?: number
  // ORCA_RELAY_EDGE_STICKY_VERIFY=1. Absent: the sticky check is exactly as before.
  stickyVerify?: boolean
  // ORCA_RELAY_EDGE_REGIONLESS_DRAIN_COHORT=1 (EdgeCohortJudgement 'drain'). Absent: a regionless
  // ask of a host off the edge is judged 'none' exactly as before.
  regionlessDrainCohort?: boolean
  // ORCA_RELAY_EDGE_REGIONLESS_GENERAL_COHORT=1 (EdgeCohortJudgement 'general'). Absent: a regionless
  // ask of a host with no row, or on a general cell, is judged 'none' exactly as before.
  regionlessGeneralCohort?: boolean
  // ORCA_RELAY_EDGE_RESOLVE_NO_PLACEMENT=1: a phone's /v1/resolve never places a host (no row, or a
  // row on a cell that is not live); it is answered 503 host_unassigned until the desktop's own
  // /v1/assign places it. Absent: resolve places it on a GCE cell exactly as before.
  resolveNoPlacement?: boolean
}

// An edge outage must not strand every leaving host on 503s: after this long of nothing but
// failed exports, a leaving host keeps its Postgres devices and is placed anyway.
export const EDGE_EXPORT_SKIP_AFTER_MS = 120_000
// Export failures further apart than this are not one outage (see EdgeAssignments.leaveEdge).
export const EDGE_EXPORT_FAILURE_GAP_MS = 30_000

function edgeCohortHash(relayHostId: string): number {
  return createHash('sha256').update(`edge-cohort:${relayHostId}`).digest().readUInt32BE(0)
}

export function edgeCohortBucket(relayHostId: string): number {
  return edgeCohortHash(relayHostId) % 100
}

// The percent bucket times ten plus a digit from the hash's higher part, so for every percent P a
// host is under P × 10 permille exactly when it is under P percent: no host moves when the env
// percent becomes the equal permille.
export function edgeCohortBucketPermille(relayHostId: string): number {
  const hash = edgeCohortHash(relayHostId)
  return (hash % 100) * 10 + (Math.floor(hash / 100) % 10)
}

// A host's place in the front door country ramp for asks naming (or judged as) `region`.
export function edgeFrontDoorRampPosition(
  config: EdgeRelayConfig,
  flags: EdgeControlFlags,
  relayHostId: string,
  region: RelayRegion
): EdgeFrontDoorRampPosition {
  return {
    bucketPermille: edgeCohortBucketPermille(relayHostId),
    regionalPermille: edgeRegionRolloutPermille(config, flags, region)
  }
}

// Whether director/edge.json stages this host for 'general' judgements
// (ORCA_RELAY_EDGE_REGIONLESS_GENERAL_COHORT): only while regionlessGeneralCountryRegions is set, and
// only a host whose cohort bucket is under regionlessGeneralPermille (absent: 0, nobody).
export function edgeRegionlessGeneralStaged(flags: EdgeControlFlags, relayHostId: string): boolean {
  return (
    flags.regionlessGeneralCountryRegions !== undefined &&
    edgeCohortBucketPermille(relayHostId) < (flags.regionlessGeneralPermille ?? 0)
  )
}

// Mode off or down empties the cohort. Otherwise deny wins, then host allow or a host listed by id
// on a front door (director/edge.json frontDoor.hosts), then region scope and the region's country
// exclusion; within the region, account allow or the region's rollout.
// `country`: the ask's (null when unknown); undefined when the caller has no ask (the evacuation
// sweep), which skips the exclusion. Region 'any' (the sweep, for a host with no recorded region)
// has no scope or exclusion and uses the highest in-scope rollout.
export function inEdgeCohort(
  config: EdgeRelayConfig,
  relayHostId: string,
  region: RelayRegion | undefined | 'any',
  userId?: string,
  country?: string | null
): boolean {
  const flags = config.control?.() ?? EDGE_CONTROL_DEFAULTS
  if (flags.mode !== 'on') return false
  if (config.denyHosts.has(relayHostId)) return false
  if (config.allowHosts.has(relayHostId)) return true
  if (edgeFrontDoorListsHost(flags, config.frontDoorUrls, relayHostId)) { return true }
  let rollout: number
  if (region === 'any') {
    rollout = edgeAnyRegionRolloutPermille(config, flags)
  } else {
    const asked = region ?? RELAY_DEFAULT_REGION
    const regional = edgeRegionRolloutPermille(config, flags, asked)
    if (regional === undefined) {
      return false
    }
    if (country !== undefined && edgeCountryExcluded(flags, asked, country)) {
      // The front door country ramp admits part of an excluded country, never past the region's own
      // rollout (frontDoorCountryRolloutPermille).
      return edgeFrontDoorRampAdmits(flags, config.frontDoorUrls, country, edgeFrontDoorRampPosition(config, flags, relayHostId, asked))
    }
    rollout = regional
  }
  if (userId !== undefined && config.allowUsers?.has(userId)) return true
  return edgeCohortBucketPermille(relayHostId) < rollout
}

// Whether the host's assignment row may be on the edge, so an ask that is not moving it there must
// read the row (leave) first. A host reaches the edge only through the cohort (its bucket under the
// rollout) or an allow list, and cohorts only grow with the rollout, so a host above the highest
// rollout ever applied (leaveCeilingPermille) never had an edge row. Unset: every host may.
// Mode is ignored: hosts leave under off and down too.
export function mayBeOnEdge(config: EdgeRelayConfig, relayHostId: string, userId?: string): boolean {
  const flags = config.control?.() ?? EDGE_CONTROL_DEFAULTS
  if (flags.leaveCeilingPermille === undefined) return true
  if (config.allowHosts.has(relayHostId) || config.denyHosts.has(relayHostId)) return true
  if (edgeFrontDoorListsHost(flags, config.frontDoorUrls, relayHostId)) { return true }
  if (userId !== undefined && config.allowUsers?.has(userId)) return true
  const ceiling = Math.max(
    flags.leaveCeilingPermille,
    edgeRolloutPermille(config.rolloutPercent, flags),
    ...Object.values(flags.regionRolloutPermille ?? {}),
    config.rolloutPercent * 10
  )
  return edgeCohortBucketPermille(relayHostId) < ceiling
}

// Another director holds the host's row, or the host is on the edge and cannot leave yet (its
// desktop is still connected there): retry shortly.
export class EdgeMoveBusyError extends Error {
  constructor() {
    super('relay_edge_move_busy')
  }
}

// The edge refused the export because the host's desktop is connected there (a live control). For a
// leave nobody needs now (exclusion, rollout decrease, with mode on) the ask is answered with the
// host's edge assignment instead (EdgeAssignments.stayOnEdge), so a connected desktop never loops on
// 503s; the host leaves at a later ask, once its control is gone.
export class EdgeHostLiveError extends EdgeMoveBusyError {}

export const EDGE_MOVE_BUSY_RETRY_AFTER_SECONDS = 2

// Edge admin calls one director may have in flight while it holds assignment row locks (pushes of
// moves). A move that would exceed it is deferred rather than queued behind a slow edge.
export const EDGE_LOCKED_CALLS_MAX = 8

// Locked pushes a director may hold at once with a database pool of `poolMax`. Each push holds a
// pooled connection (its transaction) for up to the admin timeout, so pushes up to the pool size
// starve every other query on the instance (pool acquire timeouts, director 503s). Leave two
// connections free; at least one push, never more than EDGE_LOCKED_CALLS_MAX.
export function edgeLockedCallsMax(poolMax: number): number {
  return Math.max(1, Math.min(EDGE_LOCKED_CALLS_MAX, poolMax - 2))
}

// The move cannot happen on this ask (old-cell units still held, the edge did not take the push,
// this director already has EDGE_LOCKED_CALLS_MAX pushes in flight, or a keep-only ask found the
// row off the edge) and nothing changed: the host
// stays where it is and moves on a later ask.
export class EdgeMoveDeferredError extends Error {
  constructor(
    readonly reason: 'units_held' | 'push_failed' | 'edge_busy' | 'not_on_edge' | 'not_draining' | 'not_general',
    // units_held only: the row's counters hold nothing but one control unit (what moveOwnControl
    // could take on a qualifying ask), so the deferral log can count them. Counters only.
    readonly ownControlOnly = false,
    // units_held only: which counters the row holds, so the deferral log shows what blocks moves.
    // Counts only, never identities.
    readonly held?: EdgeHeldCounters,
    // units_held only: why drain-stale did not take the row. Counts and lease kinds, never identities.
    readonly stale?: EdgeStaleDetail
  ) {
    super(`relay_edge_move_deferred:${reason}`)
  }
}

// An operator's dormant move (EdgeAssignments.moveDormantToEdge) was refused under the row lock and
// nothing changed. The reason is all the caller logs or answers: never an identity.
export type EdgeDormantMoveRefusal =
  | 'assignment_not_found'
  | 'already_on_edge'
  | 'source_mismatch'
  | 'units_held'
  | 'not_dormant'
  | 'lease_live'
  | 'migration_open'
  // From the caller's seat map check (EdgeDormantMoveGuard.recheck).
  | 'host_seated'
  | 'host_recently_seated'
  | 'host_booked'
  | 'feed_not_fresh'
  // From the dead-source proof (EdgeDormantMoveGuard.deadSource).
  | 'source_not_fenced'
  | 'source_returned'

export class EdgeDormantMoveRefusedError extends Error {
  constructor(readonly reason: EdgeDormantMoveRefusal) {
    super(`relay_edge_dormant_move_refused:${reason}`)
  }
}

// What a dormant move requires of the row, judged under its lock (EdgeAssignments.refuseUnlessDormant).
// staleCounters: the source cell admits from memory (reserve mode), so counters no live lease backs
// are allowed, exactly as drain-stale's heldUnits stale path allows them; on a database-mode cell
// the counters are the truth and must all be zero.
// recheck: the caller's in-memory evidence that the host is not live (the seat map), judged again
// under the row lock and once more after the push, before the commit. A refusal at either point
// rolls the move back: the map only ever learns of a join after the fact, so the later it is
// read, the narrower the window in which a host that just connected could be moved.
// deadSource: the source cell has no process to poll (a fenced GCE cell at size 0), so recheck
// carries no feed from it. `proof` (RelayAssignmentStore.deadDormantEdgeSource) must then show,
// inside the move's transaction, that the process the caller snapshotted is gone for good.
export type EdgeDormantMoveGuard = {
  sourceCellId: string
  staleCounters: boolean
  recheck?: () => EdgeDormantMoveRefusal | null
  deadSource?: {
    runtimeIncarnation: string
    proof: (
      transaction: RelayDatabase,
      cellId: string,
      runtimeIncarnation: string
    ) => Promise<EdgeDormantMoveRefusal | null>
  }
}

export type EdgeHeldCounters = {
  controls: number
  splices: number
  invites: number
  installs: number
  confirmations: number
  migrationLeases: number
}

// Why a units_held row did not move as stale: candidate is false when the ask carried no
// reserve-mode cells or the row's cell is not one of them; otherwise the lease counts under the lock.
export type EdgeStaleDetail = {
  candidate: boolean
  leases?: number
  liveLeases?: number
  liveKinds?: string[]
  otherCellLeases?: number
}

type Identity = { userId: string; relayHostId: string }

// How a host's own ask may use a front door (EdgeAssignments.moveToEdge).
// - frontDoor: the origin director/edge.json maps this ask to; undefined is the edge's own URL.
// - byCountry: mapped by the ask's country (not only by host id), so its object is placed in apac.
// - switchable: this ask is a real reconnect, so a host already on the edge may change origin (at
//   a newer epoch). The shipped desktop sends `reconnect: true` without `regionCorrection` only
//   from its drain path (a drain or a lost control), which adopts a new origin at once. It also
//   sends `reconnect: true` with `regionCorrection: issue-window` from its hourly region refresh
//   while connected (the new epoch would only be deferred, leaving the control on the old origin
//   while phones move) and from its initial open, which cannot be told apart from it. Neither
//   switches; a fresh desktop switches at its first drain (≤ 6.5 h, the edge's control lease).
//
// Operating rule (mixed versions): an older director answers the edge URL at whatever epoch the
// row has, so with both versions serving, one host can see two URLs at one epoch. Both reach the
// same object, but phones keep the first. So: deploy the image everywhere with
// ORCA_RELAY_EDGE_FRONT_DOOR_URLS unset; set the env, then the flag, only once every serving
// revision is new; to roll back, remove frontDoor and wait for mapped hosts to move back (their
// next drain) before rolling back the env or the image. Env skew matters as much: a director
// whose ORCA_RELAY_EDGE_FRONT_DOOR_URLS lacks a recorded URL answers the edge URL and clears the
// record, so every serving revision must carry the same list.
//
// A switch is written ahead as pending (relay_edge_host_regions.pending_epoch) before its push is
// sent, and every later front-door-aware ask of the host finishes it first, so a push that timed
// out after landing never leaves the director answering below the edge's epoch. Only directors
// with the env set read it: unset the env or roll the image back only with no pending row left
// (SELECT count(*) FROM relay_edge_host_regions WHERE pending_epoch IS NOT NULL).
// Phones (edgeAssignment) do not finish a pending switch: until the host's next ask does, they are
// answered the row's epoch and may get WRONG_CELL from an edge already past it, then re-resolve.
export type EdgeRoute = { frontDoor?: string; byCountry?: boolean; switchable: boolean }

// keepOnly: answer only a host whose row is (under the lock) on the edge; anything else throws
// EdgeMoveDeferredError('not_on_edge') with nothing written (cohortRegion 'host', regionless asks).
// It never writes the host's region either.
// ownControl: this ask may move a host whose old cell holds only the host's own control
// (director/edge.json moveOwnControl, edgeMoveOwnControlAsk); see EdgeAssignments.heldUnits.
// staleOnReserveCells: reserve-mode cells (moveOwnControl 'drain-stale', a qualifying ask). A row
// on one of them whose counters no lease backs moves with them zeroed.
// dormant: an operator's move of a dormant host, only through moveDormantToEdge, which passes no
// route (so never the front-door path); never set by an ask.
// drain: a 'drain' judgement's move. Under the row lock the row must still be on that cell, the cell
// still draining, and no migration or region rehome open (even with no units held); otherwise
// EdgeMoveDeferredError ('not_draining' or 'units_held') with nothing written.
// general: a 'general' judgement's move. Under the row lock the row must still be on that cell and
// the cell still general (cellId null: the row still absent), and no migration or region rehome
// open; otherwise EdgeMoveDeferredError ('not_general' or 'units_held') with nothing written. A row
// a concurrent ask put on the edge meanwhile is answered there, as for drain.
export type EdgeMoveOptions = {
  keepOnly?: boolean
  drain?: { cellId: string; rule: EdgeDrainCellRule }
  general?: { cellId: string | null; rule: EdgeDrainCellRule }
  ownControl?: boolean
  staleOnReserveCells?: ReadonlySet<string>
  dormant?: EdgeDormantMoveGuard
}

// What a move takes off the host's old cell (EdgeAssignments.heldUnits): its own control unit and
// lease, or (activityId null, units 0) only stale unleased counters on a reserve-mode cell.
type OwnControl = { cellId: string; assignmentEpoch: number; activityId: string | null; units: number }

// How an ask's cohort is judged (EdgeAssignments.judgeCohort).
// - ask: by the region the ask names (none: RELAY_DEFAULT_REGION), as without cohortRegion.
// - record: a regionless ask of a host on the edge, by its recorded region; with no valid record
//   'any' (the highest in-scope rollout, as the evacuation sweep judges it), never the default
//   region. It may only keep the host there (keepOnly, which writes no record), never move it on.
// - drain: (regionlessDrainCohort) a regionless ask of a host whose row is on a cell that is not
//   draining (EdgeDrainCellRule: isolated for a roll right now, or its own feed says draining), by
//   the region a dormant edge move would judge it by (dormantRegionOf). Unlike 'record' it may move
//   the host onto the edge (and records that region), since re-placing it on another GCE cell is the
//   only other answer. The move re-checks the cell under the row lock (EdgeMoveOptions.drain).
// - general: (regionlessGeneralCohort, staged by director/edge.json regionlessGeneralPermille) a
//   regionless ask of a host whose row is on a general cell (EdgeDrainCellRule.general: admitting,
//   database admit mode, not draining), or of a host with no row (cellId null), by the host's
//   recorded preference, else by the operator's map of the ask's country
//   (regionlessGeneralCountryRegions); never by the cell's region or a default, so an unknown or
//   unmapped country is not judged. Like drain it may move the host onto the edge and records that
//   region; the move re-checks under the row lock (EdgeMoveOptions.general).
// - none: a regionless ask of a host with no edge row: never moved on, and nothing to leave.
export type EdgeCohortJudgement =
  | { by: 'ask'; region: RelayRegion | undefined }
  | { by: 'record'; region: RelayRegion | 'any' }
  | { by: 'drain'; region: RelayRegion; cellId: string }
  | { by: 'general'; region: RelayRegion; cellId: string | null }
  | { by: 'none' }

// AssignmentStore.edgeDrainCellRule, on values the edge's reads already hold (no read of its own):
// whether a GCE cell is draining or general, and the region its host is judged by.
export type EdgeDrainCellRule = {
  draining(cell: { cellId: string; admissionState: unknown; rollIsolatedAt: number | undefined }): boolean
  // admitMode: relay_cell_admit_modes.admit_mode, null without a row (database mode).
  general(cell: { cellId: string; admissionState: unknown; rollIsolatedAt: number | undefined; admitMode: unknown }): boolean
  region(preferredRegion: RelayRegion | undefined, cellRegion: RelayRegion | undefined): RelayRegion
}

// Thrown out of the switch's first transaction (nothing written): the pending switch must be
// committed on its own before any push is sent (EdgeAssignments.moveToEdgeWithFrontDoor).
class FrontDoorSwitchIntent extends Error {
  constructor(
    readonly epoch: number,
    readonly cellUrl: string | undefined
  ) {
    super('relay_edge_front_door_switch_intent')
  }
}

type EpochSource = {
  seatsOf(userId: string, relayHostId: string): Array<{ epoch: number }>
  recentlyLeftOf(userId: string, relayHostId: string, now: number): Array<{ epoch: number }>
  bookingOf(userId: string, relayHostId: string): { epoch: number } | undefined
}

// Highest epoch the director's seat map knows for the host, so an edge epoch is minted above every
// epoch a reserve cell or a phone may already hold.
export function mapEpochFloor(source: EpochSource | undefined, identity: Identity, now: number): number {
  if (!source) return 0
  const known = [
    ...source.seatsOf(identity.userId, identity.relayHostId).map((seat) => seat.epoch),
    ...source.recentlyLeftOf(identity.userId, identity.relayHostId, now).map((entry) => entry.epoch),
    source.bookingOf(identity.userId, identity.relayHostId)?.epoch ?? 0
  ]
  return Math.max(0, ...known)
}

const DEVICE_COLUMNS = [
  'user_id',
  'relay_host_id',
  'relay_device_id',
  'current_hash',
  'current_version',
  'current_expires_at',
  'grace_hash',
  'grace_version',
  'grace_expires_at',
  'revoked_at',
  'updated_at'
] as const
const NUMERIC_DEVICE_COLUMNS = new Set([
  'current_version',
  'current_expires_at',
  'grace_version',
  'grace_expires_at',
  'revoked_at',
  'updated_at'
])
const millis = z.number().int().nonnegative()
const ExportedDeviceSchema = z
  .object({
    user_id: z.string().min(1),
    relay_host_id: z.string(),
    relay_device_id: z.string().min(1).max(128),
    current_hash: z.string().min(1).max(256),
    current_version: millis,
    current_expires_at: millis,
    grace_hash: z.string().min(1).max(256).nullable(),
    grace_version: millis.nullable(),
    grace_expires_at: millis.nullable(),
    revoked_at: millis.nullable(),
    updated_at: millis
  })
  .strict()

// A cell's admission columns as EdgeDrainCellRule reads them (absent row: no state, no stamp).
function admissionOf(row: SqlRow | undefined): { admissionState: unknown; rollIsolatedAt: number | undefined } {
  const stamp = row?.roll_isolated_at
  return {
    admissionState: row?.admission_state ?? undefined,
    rollIsolatedAt: stamp === null || stamp === undefined ? undefined : Number(stamp)
  }
}

function movingHostKey(identity: Identity): string {
  return `${identity.userId}\u0000${identity.relayHostId}`
}

function optionalRegion(value: unknown): RelayRegion | undefined {
  const parsed = RelayRegionSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

export class EdgeAssignments {
  private seeded = false
  // When this director's exports started failing as unavailable; any usable answer clears it.
  private exportFailingSince: number | undefined
  private exportLastFailureAt: number | undefined
  // Edge admin calls in flight under an assignment row lock (pushes), capped at lockedCallsMax.
  private lockedCalls = 0
  // Moves onto the edge in flight on this director, by host (movingHostKey): only consulted by a
  // 'general' move's cap pre-check. Never logged.
  private readonly movingHosts = new Map<string, number>()
  // Asks by requested region × country (observe only; relay-server starts it with an IP table).
  readonly regionCountries = new EdgeRegionCountryTally()
  // ORCA_RELAY_EDGE_REGIONLESS_DRAIN_COHORT: per-minute aggregates of 'drain' judgements.
  readonly drainCohortCounters = new RegionlessDrainCohortCounters(() => this.now())
  // ORCA_RELAY_EDGE_REGIONLESS_GENERAL_COHORT: per-minute aggregates of 'general' judgements.
  readonly generalCohortCounters = new RegionlessGeneralCohortCounters(() => this.now())
  // verifyOnEdge's refused credentials: key → time the refusal lapses.
  private readonly verifyRefused = new Map<string, number>()

  // With `admin` (the edge keeps host data in its objects) every move onto the edge pushes the
  // host's devices before the answer, and every move off exports them back first.
  constructor(
    private readonly database: RelayDatabase,
    readonly config: EdgeRelayConfig,
    private readonly now: () => number = Date.now,
    private readonly admin?: EdgeAdmin,
    // Locked pushes in flight at once (edgeLockedCallsMax of the director's pool).
    private readonly lockedCallsMax: number = EDGE_LOCKED_CALLS_MAX
  ) {}

  get pushes(): boolean {
    return this.admin !== undefined
  }

  // The override answers nothing until the edge row is registered; before that a moved host's
  // phones would find no cell row and be told HOST_OFFLINE forever.
  get ready(): boolean {
    return this.seeded
  }

  async ensureEdgeCell(): Promise<void> {
    const now = this.now()
    await this.database.transaction(async (transaction) => {
      await transaction.queryLocked(`SELECT cell_id FROM relay_cells ORDER BY cell_id ASC`)
      // Row locks do not stop another director inserting the same new key; the selector row
      // lock serializes concurrent seeds, and the insert below tolerates a lost race anyway.
      const selector = await lockedSelector(transaction)
      const existing = (
        await transaction.query(`SELECT cell_url FROM relay_cells WHERE cell_id = ?`, [EDGE_CELL_ID])
      )[0]
      if (!existing) {
        // Refuse to add to a selector that already drifted; the roll that owns it must settle first.
        await requireSelectorMatchesAdmission(transaction, selector)
        await transaction.query(
          `INSERT INTO relay_cells
           (cell_id, cell_url, enabled, capacity_requests, reserved_requests,
            observed_requests, last_heartbeat_at, updated_at)
           VALUES (?, ?, 0, 0, 0, 0, ?, ?)
           ON CONFLICT (cell_id) DO NOTHING`,
          [EDGE_CELL_ID, this.config.cellUrl, now, now]
        )
      } else if (text(existing, 'cell_url') !== this.config.cellUrl) {
        await transaction.query(`UPDATE relay_cells SET cell_url = ?, updated_at = ? WHERE cell_id = ?`, [
          this.config.cellUrl,
          now,
          EDGE_CELL_ID
        ])
      }
      await registerExistingOnlyCell(transaction, EDGE_CELL_ID, now)
    })
    this.seeded = true
  }

  // Phone paths (/v1/resolve, the invite move): answer a host that is on the edge without moving
  // anything. The director's liveness rule would otherwise read the edge row as "no answer" and
  // re-place the host on a cell it is not connected to.
  async edgeAssignment(identity: Identity): Promise<RelayAssignment | null> {
    if (!this.seeded) return null
    if (this.config.frontDoorUrls !== undefined) { return await this.edgeAssignmentWithFrontDoor(identity) }
    const row = (
      await this.database.query(
        `SELECT cell_id, assignment_epoch, lease_expires_at FROM relay_assignments
         WHERE user_id = ? AND relay_host_id = ?`,
        [identity.userId, identity.relayHostId]
      )
    )[0]
    if (!row || text(row, 'cell_id') !== EDGE_CELL_ID) return null
    return this.answer(identity, integer(row, 'assignment_epoch'), integer(row, 'lease_expires_at'))
  }

  // How the host's ask is judged (EdgeCohortJudgement). With cohortRegion 'host', a regionless ask
  // (the shipped desktop's hourly region refresh, and its retry after a refused region) says
  // nothing about where the host is, so it never moves a host onto the edge nor judges it by the
  // default region: a host on the edge is judged by the region its last region-naming ask
  // recorded, and any other host stays where it is. Asks naming a region are judged, and recorded,
  // exactly as without the flag. Only a regionless ask of a host that may have an edge row reads
  // (one primary key read); hosts listed by id are judged as before, since region never matters
  // for them.
  // drainRule (only with regionlessDrainCohort): a host whose row is on a draining cell is judged
  // 'drain' rather than 'none'. The same single read then also carries the cell's admission and
  // region and the host's asked-for region, so the flag adds no read and no pool acquire.
  // With regionlessGeneralCohort, for a host director/edge.json stages (regionlessGeneralPermille)
  // while it carries regionlessGeneralCountryRegions, the same rule judges a host whose row is on a
  // general database-mode cell, or a host with no row, 'general' rather than 'none' when a region is
  // known for it (edgeGeneralRegion), from that read (which then also carries the cell's admit mode).
  async judgeCohort(
    identity: Identity,
    requestedRegion: RelayRegion | undefined,
    drainRule?: EdgeDrainCellRule,
    country?: string | null
  ): Promise<EdgeCohortJudgement> {
    const ask = { by: 'ask', region: requestedRegion } as const
    const flags = this.config.control?.() ?? EDGE_CONTROL_DEFAULTS
    if (requestedRegion !== undefined || !this.seeded || flags.mode !== 'on' || !edgeCohortByHost(flags)) { return ask }
    const { relayHostId, userId } = identity
    if (
      this.config.denyHosts.has(relayHostId) ||
      this.config.allowHosts.has(relayHostId) ||
      edgeFrontDoorListsHost(flags, this.config.frontDoorUrls, relayHostId)
    ) {
      return ask
    }
    if (!mayBeOnEdge(this.config, relayHostId, userId)) { return { by: 'none' } }
    const drain = this.config.regionlessDrainCohort === true ? drainRule : undefined
    const general =
      this.config.regionlessGeneralCohort === true && edgeRegionlessGeneralStaged(flags, relayHostId) ? drainRule : undefined
    const row = (
      await this.database.query(
        general
          ? `SELECT a.cell_id, r.region, ad.admission_state, ad.roll_isolated_at,
               cr.region AS cell_region, p.preferred_region, m.admit_mode
             FROM relay_assignments a
             LEFT JOIN relay_edge_host_regions r ON r.user_id = a.user_id AND r.relay_host_id = a.relay_host_id
             LEFT JOIN relay_cell_admission ad ON ad.cell_id = a.cell_id
             LEFT JOIN relay_cell_regions cr ON cr.cell_id = a.cell_id
             LEFT JOIN relay_assignment_region_preferences p
               ON p.user_id = a.user_id AND p.relay_host_id = a.relay_host_id
             LEFT JOIN relay_cell_admit_modes m ON m.cell_id = a.cell_id
             WHERE a.user_id = ? AND a.relay_host_id = ?`
          : drain
          ? `SELECT a.cell_id, r.region, ad.admission_state, ad.roll_isolated_at,
               cr.region AS cell_region, p.preferred_region
             FROM relay_assignments a
             LEFT JOIN relay_edge_host_regions r ON r.user_id = a.user_id AND r.relay_host_id = a.relay_host_id
             LEFT JOIN relay_cell_admission ad ON ad.cell_id = a.cell_id
             LEFT JOIN relay_cell_regions cr ON cr.cell_id = a.cell_id
             LEFT JOIN relay_assignment_region_preferences p
               ON p.user_id = a.user_id AND p.relay_host_id = a.relay_host_id
             WHERE a.user_id = ? AND a.relay_host_id = ?`
          : `SELECT a.cell_id, r.region
         FROM relay_assignments a
         LEFT JOIN relay_edge_host_regions r ON r.user_id = a.user_id AND r.relay_host_id = a.relay_host_id
         WHERE a.user_id = ? AND a.relay_host_id = ?`,
        [userId, relayHostId]
      )
    )[0]
    if (!row) {
      if (!general) { return { by: 'none' } }
      // No row, so nothing recorded: only the operator's map of the ask's country says where the
      // host is. Unknown or unmapped, the host is placed as before.
      const region = this.generalRegion(flags, undefined, country)
      if (region === undefined) { return { by: 'none' } }
      this.generalCohortCounters.record('judged')
      this.generalCohortCounters.record('judged_no_row')
      return { by: 'general', region, cellId: null }
    }
    const cellId = text(row, 'cell_id')
    if (cellId !== EDGE_CELL_ID) {
      const admission = { cellId, ...admissionOf(row) }
      if (drain && drain.draining(admission)) {
        const region = drain.region(
          optionalRegion(row.preferred_region),
          optionalRegion(row.cell_region)
        )
        this.drainCohortCounters.record('judged')
        return { by: 'drain', region, cellId }
      }
      if (general && general.general({ ...admission, admitMode: row.admit_mode ?? null })) {
        // Never the cell's region: a US or EU host placed on an Asian cell would be pinned in apac.
        const region = this.generalRegion(flags, optionalRegion(row.preferred_region), country)
        if (region === undefined) { return { by: 'none' } }
        this.generalCohortCounters.record('judged')
        return { by: 'general', region, cellId }
      }
      return { by: 'none' }
    }
    const recorded = RelayRegionSchema.safeParse(row.region)
    return { by: 'record', region: recorded.success ? recorded.data : 'any' }
  }

  // A 'general' judgement's region: the host's recorded preference, else the operator's map of the
  // ask's country (regionlessGeneralCountryRegions); undefined (not judged, counted) otherwise.
  private generalRegion(
    flags: EdgeControlFlags,
    preferred: RelayRegion | undefined,
    country: string | null | undefined
  ): RelayRegion | undefined {
    if (preferred !== undefined) { return preferred }
    // The map is only as good as the country: without ORCA_RELAY_IP_COUNTRY_TRUSTED_PROXY_ADDRESSES
    // the last X-Forwarded-For hop is the load balancer's, so the country is treated as unknown.
    if (country === undefined || country === null || (this.config.ipCountryTrustedProxies?.size ?? 0) === 0) {
      this.generalCohortCounters.record('unknown_country')
      return undefined
    }
    const map = flags.regionlessGeneralCountryRegions
    const mapped = map !== undefined && Object.hasOwn(map, country) ? map[country] : undefined
    if (mapped === undefined) { this.generalCohortCounters.record('unmapped_country') }
    return mapped
  }

  // Phone paths again, for a credential Postgres does not hold: devices paired or rotated while the
  // host is on the edge live only in its object (Postgres gets them back when the host leaves). Asks
  // the edge, read-only, and only for a host whose row is on the edge. Any edge failure, including
  // an edge from before the op, answers null: the caller's 401, as before this check existed.
  async verifyOnEdge(
    relayHostId: string,
    kind: 'resume' | 'invite',
    token: string
  ): Promise<{ identity: Identity; relayDeviceId: string; assignment: RelayAssignment } | null> {
    if (!this.seeded || !this.admin?.verify) { return null }
    const tokenHash = hashCredential(token)
    const cacheKey = `${relayHostId}:${kind}:${tokenHash}`
    const refusedUntil = this.verifyRefused.get(cacheKey)
    if (refusedUntil !== undefined) {
      if (refusedUntil > this.now()) { return null }
      this.verifyRefused.delete(cacheKey)
    }
    // relay_edge_host_regions holds a row for every host moved onto the edge (and is small), so this
    // finds the account without the credential; the join keeps only rows still on the edge.
    const users = (
      await this.database.query(
        `SELECT r.user_id FROM relay_edge_host_regions r
         JOIN relay_assignments a ON a.user_id = r.user_id AND a.relay_host_id = r.relay_host_id
         WHERE r.relay_host_id = ? AND a.cell_id = ?`,
        [relayHostId, EDGE_CELL_ID]
      )
    ).map((row) => text(row, 'user_id'))
    if (users.length === 0) { return null }
    let result
    try {
      result = await this.admin.verify({ relayHostId, kind, tokenHash })
    } catch (error) {
      if (!(error instanceof EdgeAdminUnavailableError)) { throw error }
      console.warn(JSON.stringify({ event: 'orca_relay_edge_verify_unavailable', kind, reason: error.message }))
      return null
    }
    if (result.outcome !== 'verified' || !users.includes(result.userId)) {
      this.refuseVerify(cacheKey)
      console.warn(JSON.stringify({ event: 'orca_relay_edge_verify', kind, outcome: result.outcome === 'verified' ? 'user_mismatch' : result.outcome }))
      return null
    }
    const identity = { userId: result.userId, relayHostId }
    const assignment = await this.edgeAssignment(identity)
    console.warn(JSON.stringify({ event: 'orca_relay_edge_verify', kind, outcome: assignment ? 'verified' : 'not_on_edge' }))
    return assignment ? { identity, relayDeviceId: result.relayDeviceId, assignment } : null
  }

  private refuseVerify(cacheKey: string): void {
    if (this.verifyRefused.size >= EDGE_VERIFY_NEGATIVE_MAX) {
      const oldest = this.verifyRefused.keys().next()
      if (!oldest.done) { this.verifyRefused.delete(oldest.value) }
    }
    this.verifyRefused.set(cacheKey, this.now() + EDGE_VERIFY_NEGATIVE_TTL_MS)
  }

  // As edgeAssignment, plus the front door the host's own ask recorded: its phones dial the host's
  // origin, never a different one at the same epoch.
  private async edgeAssignmentWithFrontDoor(identity: Identity): Promise<RelayAssignment | null> {
    const row = (
      await this.database.query(
        `SELECT a.cell_id, a.assignment_epoch, a.lease_expires_at, r.cell_url
         FROM relay_assignments a
         LEFT JOIN relay_edge_host_regions r ON r.user_id = a.user_id AND r.relay_host_id = a.relay_host_id
         WHERE a.user_id = ? AND a.relay_host_id = ?`,
        [identity.userId, identity.relayHostId]
      )
    )[0]
    if (!row || text(row, 'cell_id') !== EDGE_CELL_ID) { return null }
    return this.answer(
      identity,
      integer(row, 'assignment_epoch'),
      integer(row, 'lease_expires_at'),
      this.allowedFrontDoor(row.cell_url)
    )
  }

  // A recorded front door still on the boot list, else undefined (the edge's own URL).
  private allowedFrontDoor(recorded: unknown): string | undefined {
    return typeof recorded === 'string' && this.config.frontDoorUrls?.has(recorded) === true ? recorded : undefined
  }

  // The host's own ask: moves its row to the edge, minting a strictly newer epoch only when the cell
  // changes (phones accept a move only with a newer epoch; re-asks must not flap the epoch).
  // Every committed answer also records the region the cohort was judged for (relay_edge_host_
  // regions), so the evacuation sweep can drain one region's hosts: always on a move, and on a kept
  // host only when the region changed (or was never recorded). Written last, under the assignment
  // row lock, so its row lock is held only to the commit.
  //
  // Front doors (`route`, only with config.frontDoorUrls): see EdgeRoute. The answered origin is
  // recorded next to the region, and phones read it (edgeAssignment).
  async moveToEdge(
    identity: Identity,
    mapFloor: number,
    region?: RelayRegion,
    route?: EdgeRoute,
    options: EdgeMoveOptions = {}
  ): Promise<RelayAssignment> {
    const key = movingHostKey(identity)
    // A 'general' move over this director's locked push cap defers before it takes a pooled
    // connection; pushOnto's check under the lock stays the authority. Not while this director
    // already has a move of the same host in flight (whose push may hold the slot): deferring
    // would hand a row that move may be putting on the edge to the later lanes, which re-place it
    // on GCE with no export or fence. That ask goes on to the row lock (NOWAIT: busy, or the
    // on-edge answer), as before.
    if (options.general && this.lockedCalls >= this.lockedCallsMax && !this.movingHosts.has(key)) {
      throw new EdgeMoveDeferredError('edge_busy')
    }
    this.movingHosts.set(key, (this.movingHosts.get(key) ?? 0) + 1)
    try {
      return await this.moveToEdgeOnce(identity, mapFloor, region, route, options)
    } finally {
      const left = (this.movingHosts.get(key) ?? 1) - 1
      if (left > 0) { this.movingHosts.set(key, left) } else { this.movingHosts.delete(key) }
    }
  }

  private async moveToEdgeOnce(
    identity: Identity,
    mapFloor: number,
    region: RelayRegion | undefined,
    route: EdgeRoute | undefined,
    options: EdgeMoveOptions
  ): Promise<RelayAssignment> {
    if (this.config.frontDoorUrls !== undefined && route !== undefined) {
      return await this.moveToEdgeWithFrontDoor(identity, mapFloor, region, route, options)
    }
    const now = this.now()
    const leaseExpiresAt = now + ASSIGNMENT_LIMITS.activityLeaseMs
    // A 'general' move that found the row already on the edge keeps its record, as keepOnly does.
    let keepRecord = false
    const recordRegion = async (transaction: RelayDatabase, onlyIfChanged = false) => {
      // keepOnly writes no region: the record (or its absence) is what the ask was judged by.
      if (options.keepOnly === true || keepRecord) { return }
      if (options.dormant) {
        // A dormant move answers the edge's own URL: a front door left recorded from an earlier
        // stay (fenceAway's delete is best-effort) must not be what the host's phones are told.
        await transaction.query(
          `INSERT INTO relay_edge_host_regions
           (user_id, relay_host_id, region, recorded_at, cell_url, pending_epoch, pending_cell_url)
           VALUES (?, ?, ?, ?, NULL, NULL, NULL)
           ON CONFLICT (user_id, relay_host_id) DO UPDATE
             SET region = excluded.region, recorded_at = excluded.recorded_at, cell_url = NULL,
                 pending_epoch = NULL, pending_cell_url = NULL`,
          [identity.userId, identity.relayHostId, region ?? RELAY_DEFAULT_REGION, now]
        )
        return
      }
      await transaction.query(
        `INSERT INTO relay_edge_host_regions (user_id, relay_host_id, region, recorded_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id, relay_host_id) DO UPDATE
           SET region = excluded.region, recorded_at = excluded.recorded_at
           ${onlyIfChanged ? 'WHERE relay_edge_host_regions.region IS DISTINCT FROM excluded.region' : ''}`,
        [identity.userId, identity.relayHostId, region ?? RELAY_DEFAULT_REGION, now]
      )
    }
    const verdict = await this.preVerifySticky(identity, { region })
    return await this.database.transaction(async (transaction) => {
      let rows: SqlRow[]
      try {
        rows = await transaction.queryLocked(
          `SELECT * FROM relay_assignments WHERE user_id = ? AND relay_host_id = ?`,
          [identity.userId, identity.relayHostId],
          { failIfUnavailable: true }
        )
      } catch (error) {
        if (error instanceof Error && error.message === 'database_lock_unavailable') throw new EdgeMoveBusyError()
        throw error
      }
      const row = rows[0]
      if (options.keepOnly === true && (!row || text(row, 'cell_id') !== EDGE_CELL_ID)) {
        throw new EdgeMoveDeferredError('not_on_edge')
      }
      if (options.drain) { await this.recheckDrain(transaction, identity, row, options.drain) }
      if (options.general && (await this.recheckGeneral(transaction, identity, row, options.general))) {
        keepRecord = true
      }
      // Before any branch below writes: a dormant move never inserts a row or refreshes an edge one.
      if (options.dormant) { await this.refuseUnlessDormant(transaction, identity, row, options.dormant) }
      if (!row) {
        const epoch = mapFloor + 1
        // A missing row locks nothing: a concurrent first ask may insert it first. The loser
        // answers the winner's row, so both asks return one epoch.
        const inserted = await transaction.query(
          `INSERT INTO relay_assignments
           (user_id, relay_host_id, cell_id, assignment_epoch, lease_expires_at, last_activity_at,
            reserved_controls, reserved_splices, reserved_invites, pending_installs,
            pending_confirmations, migration_leases)
           VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0)
           ON CONFLICT (user_id, relay_host_id) DO NOTHING
           RETURNING assignment_epoch`,
          [identity.userId, identity.relayHostId, EDGE_CELL_ID, epoch, leaseExpiresAt, now]
        )
        if (inserted.length === 1) {
          const pushed = await this.pushOnto(transaction, identity, epoch, region)
          await recordRegion(transaction)
          return this.answer(identity, pushed, leaseExpiresAt)
        }
        const winner = (
          await transaction.query(
            `SELECT cell_id, assignment_epoch, lease_expires_at FROM relay_assignments
             WHERE user_id = ? AND relay_host_id = ?`,
            [identity.userId, identity.relayHostId]
          )
        )[0]
        if (!winner || text(winner, 'cell_id') !== EDGE_CELL_ID) {
          // 'general' judged the row absent; a concurrent ask placed it on a GCE cell meanwhile:
          // nothing moved, and today's path answers that row.
          if (options.general) { throw new EdgeMoveDeferredError('not_general') }
          throw new EdgeMoveBusyError()
        }
        return this.answer(identity, integer(winner, 'assignment_epoch'), integer(winner, 'lease_expires_at'))
      }
      if (text(row, 'cell_id') === EDGE_CELL_ID) {
        const rowEpoch = integer(row, 'assignment_epoch')
        const displaced = await this.displacedBy(transaction, identity, row, now, false, verdict)
        if (displaced !== undefined) {
          const pushed = await this.reclaim(
            transaction,
            identity,
            Math.max(rowEpoch, displaced, mapFloor) + 1,
            leaseExpiresAt,
            now,
            region
          )
          await recordRegion(transaction)
          return this.answer(identity, pushed, leaseExpiresAt)
        }
        await transaction.query(
          `UPDATE relay_assignments SET lease_expires_at = ?, last_activity_at = ?
           WHERE user_id = ? AND relay_host_id = ?`,
          [leaseExpiresAt, now, identity.userId, identity.relayHostId]
        )
        await recordRegion(transaction, true)
        return this.answer(identity, rowEpoch, leaseExpiresAt)
      }
      const heldBefore = requestUnits(row)
      let own = await this.heldUnits(transaction, identity, row, options)
      // A dormant move always takes the old cell's share with it (a zero-unit release): its control
      // connection reservations at the old epoch are released, as rebalance-dormant releases them,
      // so nothing of the host is left counted on a cell being retired.
      if (options.dormant && !own) {
        own = { cellId: text(row, 'cell_id'), assignmentEpoch: integer(row, 'assignment_epoch'), activityId: null, units: 0 }
      }
      const epoch = Math.max(integer(row, 'assignment_epoch'), mapFloor) + 1
      await this.writeMove(transaction, identity, epoch, leaseExpiresAt, now, own)
      // Still under the row lock: the row commits only once the edge holds the host's data.
      const pushed = await this.pushOnto(transaction, identity, epoch, region)
      // The push took time: a seat that appeared meanwhile rolls the move back. The edge then holds
      // an epoch the row never committed, as after any push whose move did not commit; a later
      // push re-mints above it (pushOnto), and nothing answers the edge for the host until then.
      const lateRefusal = options.dormant?.recheck?.()
      if (lateRefusal) { throw new EdgeDormantMoveRefusedError(lateRefusal) }
      await recordRegion(transaction)
      // A dead source's runtime row is locked (refuseUnlessDormant), and a heartbeat or fence
      // attestation holding the source's relay_cells row waits on it: the release below would
      // then wait on them in turn. Taken NOWAIT, and only now, after the push, so the row every
      // placement's inventory lock covers is held for the commit alone.
      if (own && options.dormant?.deadSource) {
        try {
          await transaction.queryLocked(`SELECT cell_id FROM relay_cells WHERE cell_id = ?`, [own.cellId], {
            failIfUnavailable: true
          })
        } catch (error) {
          if (error instanceof Error && error.message === 'database_lock_unavailable') { throw new EdgeMoveBusyError() }
          throw error
        }
      }
      if (own) { await this.releaseOldCellUnits(transaction, identity, own, now) }
      console.warn(
        JSON.stringify({
          event: 'orca_relay_edge_moved',
          fromCellId: text(row, 'cell_id'),
          assignmentEpoch: pushed,
          ...(options.dormant ? { dormant: true } : {}),
          ...(own
            ? own.activityId === null
              ? heldBefore > 0 ? { staleUnits: true } : {}
              : { ownControl: true }
            : {})
        })
      )
      return this.answer(identity, pushed, leaseExpiresAt)
    })
  }

  // An operator's move of one dormant host off a GCE cell being retired (POST
  // /v1/admin/edge-move-dormant). The host makes no ask, so nothing else would ever move its row.
  // Exactly the ask's move (moveToEdge): one transaction under the assignment row lock, a strictly
  // newer epoch above mapFloor, the push under the locked-call cap, the region record and the
  // moved log; refuseUnlessDormant only decides, under that lock, whether the row may move at all.
  // No front door: the host's own next ask picks its origin (route.switchable), so a dormant host
  // is answered the edge's own URL until then.
  async moveDormantToEdge(
    identity: Identity,
    mapFloor: number,
    region: RelayRegion,
    guard: EdgeDormantMoveGuard
  ): Promise<RelayAssignment> {
    return await this.moveToEdge(identity, mapFloor, region, undefined, {
      dormant: guard,
      // heldUnits' stale path, limited to the one cell this move names.
      ...(guard.staleCounters ? { staleOnReserveCells: new Set([guard.sourceCellId]) } : {})
    })
  }

  // The dormant move's checks, under the assignment row lock, in the lock order every lease writer
  // uses (assignment, then leases). Dormant is rebalance-dormant's rule (mayNormallyReassign: no
  // counters and no activity for ASSIGNMENT_LIMITS.dormantTtlMs); on a reserve-mode cell stale
  // counters are judged as zero, as heldUnits' stale path treats them, and no lease may be live.
  private async refuseUnlessDormant(
    transaction: RelayDatabase,
    identity: Identity,
    row: SqlRow | undefined,
    guard: EdgeDormantMoveGuard
  ): Promise<void> {
    if (!row) { throw new EdgeDormantMoveRefusedError('assignment_not_found') }
    const cellId = text(row, 'cell_id')
    if (cellId === EDGE_CELL_ID) { throw new EdgeDormantMoveRefusedError('already_on_edge') }
    if (cellId !== guard.sourceCellId) { throw new EdgeDormantMoveRefusedError('source_mismatch') }
    const units = requestUnits(row)
    if (units > 0 && !guard.staleCounters) { throw new EdgeDormantMoveRefusedError('units_held') }
    const now = this.now()
    // Stale counters (reserve mode only, see above) are judged as zero; the dormant TTL still applies.
    const counter = (field: string) => (guard.staleCounters ? 0 : integer(row, field))
    const record = {
      relayHostId: identity.relayHostId,
      cellId,
      assignmentEpoch: integer(row, 'assignment_epoch'),
      leaseExpiresAt: integer(row, 'lease_expires_at'),
      lastActivityAt: integer(row, 'last_activity_at'),
      reservedControls: counter('reserved_controls'),
      reservedSplices: counter('reserved_splices'),
      reservedInvites: counter('reserved_invites'),
      pendingInstalls: counter('pending_installs'),
      pendingConfirmations: counter('pending_confirmations'),
      migrationLeases: counter('migration_leases')
    }
    if (!mayNormallyReassign(record, now)) { throw new EdgeDormantMoveRefusedError('not_dormant') }
    let leases: SqlRow[]
    try {
      leases = await transaction.queryLocked(
        `SELECT expires_at FROM relay_assignment_activity_leases
         WHERE user_id = ? AND relay_host_id = ? ORDER BY activity_id ASC`,
        [identity.userId, identity.relayHostId],
        { failIfUnavailable: true }
      )
    } catch (error) {
      // Someone holds the host's leases right now: not dormant enough to wait on, retry later.
      if (error instanceof Error && error.message === 'database_lock_unavailable') { throw new EdgeMoveBusyError() }
      throw error
    }
    // Any cell's lease counts: a live one anywhere means the host is not dormant.
    if (leases.some((lease) => integer(lease, 'expires_at') > now)) {
      throw new EdgeDormantMoveRefusedError('lease_live')
    }
    try {
      await this.deferIfMigrating(transaction, identity)
    } catch (error) {
      if (error instanceof EdgeMoveDeferredError) { throw new EdgeDormantMoveRefusedError('migration_open') }
      throw error
    }
    // Last of the locks before the push (assignment, leases, then the source's runtime row, taken
    // only for a disabled, silent cell), held to the commit: a process returning to the source
    // cannot record a heartbeat until the move is decided.
    const dead = guard.deadSource
    if (dead) {
      let unproven: EdgeDormantMoveRefusal | null
      try {
        unproven = await dead.proof(transaction, guard.sourceCellId, dead.runtimeIncarnation)
      } catch (error) {
        // A heartbeat, a fence or another move off this cell holds the runtime row: retry later.
        if (error instanceof Error && error.message === 'database_lock_unavailable') { throw new EdgeMoveBusyError() }
        throw error
      }
      if (unproven) { throw new EdgeDormantMoveRefusedError(unproven) }
    }
    // The seat map again, now that no ask of this host can change the row under us.
    const refusal = guard.recheck?.()
    if (refusal) { throw new EdgeDormantMoveRefusedError(refusal) }
  }

  private async moveToEdgeWithFrontDoor(
    identity: Identity,
    mapFloor: number,
    region: RelayRegion | undefined,
    route: EdgeRoute,
    options: EdgeMoveOptions
  ): Promise<RelayAssignment> {
    try {
      return await this.frontDoorAttempt(identity, mapFloor, region, route, options)
    } catch (error) {
      if (!(error instanceof FrontDoorSwitchIntent)) { throw error }
      // Write-ahead: the switch's epoch is recorded as pending, committed, before its push is sent.
      // From then on every ask of this host (any shape) first completes it (frontDoorAttempt), so
      // the director never answers an epoch below one the edge may hold.
      await this.recordPendingSwitch(identity, region, error.epoch, error.cellUrl)
      try {
        return await this.frontDoorAttempt(identity, mapFloor, region, route, options)
      } catch (retryError) {
        // Nothing was pending to finish (another director moved the row meanwhile, e.g. while
        // directors read different edge.json generations) and this ask wants a switch again:
        // busy, and the host re-asks once the directors agree.
        if (retryError instanceof FrontDoorSwitchIntent) { throw new EdgeMoveBusyError() }
        throw retryError
      }
    }
  }

  // Its own short transaction under the assignment row lock. Only while the row is on the edge
  // below the pending epoch: a host that moved meanwhile has nothing to complete.
  private async recordPendingSwitch(
    identity: Identity,
    region: RelayRegion | undefined,
    epoch: number,
    cellUrl: string | undefined
  ): Promise<void> {
    await this.database.transaction(async (transaction) => {
      let rows: SqlRow[]
      try {
        rows = await transaction.queryLocked(
          `SELECT cell_id, assignment_epoch FROM relay_assignments WHERE user_id = ? AND relay_host_id = ?`,
          [identity.userId, identity.relayHostId],
          { failIfUnavailable: true }
        )
      } catch (error) {
        if (error instanceof Error && error.message === 'database_lock_unavailable') {
          throw new EdgeMoveBusyError()
        }
        throw error
      }
      const row = rows[0]
      if (!row || text(row, 'cell_id') !== EDGE_CELL_ID || integer(row, 'assignment_epoch') >= epoch) {
        return
      }
      await transaction.query(
        `INSERT INTO relay_edge_host_regions
         (user_id, relay_host_id, region, recorded_at, cell_url, pending_epoch, pending_cell_url)
         VALUES (?, ?, ?, ?, NULL, ?, ?)
         ON CONFLICT (user_id, relay_host_id) DO UPDATE
           SET pending_epoch = excluded.pending_epoch, pending_cell_url = excluded.pending_cell_url`,
        [identity.userId, identity.relayHostId, region ?? RELAY_DEFAULT_REGION, this.now(), epoch, cellUrl ?? null]
      )
    })
  }

  private async frontDoorAttempt(
    identity: Identity,
    mapFloor: number,
    region: RelayRegion | undefined,
    route: EdgeRoute,
    options: EdgeMoveOptions
  ): Promise<RelayAssignment> {
    const now = this.now()
    const leaseExpiresAt = now + ASSIGNMENT_LIMITS.activityLeaseMs
    const chosen = this.allowedFrontDoor(route.frontDoor)
    const viaFrontDoor = chosen !== undefined
    // apac only for a host mapped by its country: a host listed by id (dogfood, a VPN) may be anywhere.
    const placeApac = viaFrontDoor && route.byCountry === true
    // A 'general' move that found the row already on the edge keeps its recorded region.
    let keepRecord = false
    const record = async (transaction: RelayDatabase, cellUrl: string | undefined, onlyIfChanged = false) => {
      // Every committed answer here also clears any pending switch (completed, or left behind).
      if (options.keepOnly === true || keepRecord) {
        // keepOnly writes no region (the record, or its absence, is what the ask was judged by)
        // and inserts nothing: no record already answers the edge's own URL.
        await transaction.query(
          `UPDATE relay_edge_host_regions
           SET recorded_at = ?, cell_url = ?, pending_epoch = NULL, pending_cell_url = NULL
           WHERE user_id = ? AND relay_host_id = ?
           ${onlyIfChanged ? 'AND (cell_url IS DISTINCT FROM ? OR pending_epoch IS NOT NULL)' : ''}`,
          [now, cellUrl ?? null, identity.userId, identity.relayHostId, ...(onlyIfChanged ? [cellUrl ?? null] : [])]
        )
        return
      }
      await transaction.query(
        `INSERT INTO relay_edge_host_regions
         (user_id, relay_host_id, region, recorded_at, cell_url, pending_epoch, pending_cell_url)
         VALUES (?, ?, ?, ?, ?, NULL, NULL)
         ON CONFLICT (user_id, relay_host_id) DO UPDATE
           SET region = excluded.region, recorded_at = excluded.recorded_at, cell_url = excluded.cell_url,
               pending_epoch = NULL, pending_cell_url = NULL
           ${
             onlyIfChanged
               ? `WHERE relay_edge_host_regions.region IS DISTINCT FROM excluded.region
                    OR relay_edge_host_regions.cell_url IS DISTINCT FROM excluded.cell_url
                    OR relay_edge_host_regions.pending_epoch IS NOT NULL`
               : ''
           }`,
        [identity.userId, identity.relayHostId, region ?? RELAY_DEFAULT_REGION, now, cellUrl ?? null]
      )
    }
    const verdict = await this.preVerifySticky(identity, { region, viaFrontDoor: placeApac })
    return await this.database.transaction(async (transaction) => {
      let rows: SqlRow[]
      try {
        rows = await transaction.queryLocked(
          `SELECT * FROM relay_assignments WHERE user_id = ? AND relay_host_id = ?`,
          [identity.userId, identity.relayHostId],
          { failIfUnavailable: true }
        )
      } catch (error) {
        if (error instanceof Error && error.message === 'database_lock_unavailable') {
          throw new EdgeMoveBusyError()
        }
        throw error
      }
      const row = rows[0]
      if (options.keepOnly === true && (!row || text(row, 'cell_id') !== EDGE_CELL_ID)) {
        throw new EdgeMoveDeferredError('not_on_edge')
      }
      if (options.drain) { await this.recheckDrain(transaction, identity, row, options.drain) }
      if (options.general && (await this.recheckGeneral(transaction, identity, row, options.general))) {
        keepRecord = true
      }
      if (!row) {
        const epoch = mapFloor + 1
        const inserted = await transaction.query(
          `INSERT INTO relay_assignments
           (user_id, relay_host_id, cell_id, assignment_epoch, lease_expires_at, last_activity_at,
            reserved_controls, reserved_splices, reserved_invites, pending_installs,
            pending_confirmations, migration_leases)
           VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0)
           ON CONFLICT (user_id, relay_host_id) DO NOTHING
           RETURNING assignment_epoch`,
          [identity.userId, identity.relayHostId, EDGE_CELL_ID, epoch, leaseExpiresAt, now]
        )
        if (inserted.length === 1) {
          const pushed = await this.pushOnto(transaction, identity, epoch, region, { viaFrontDoor: placeApac })
          await record(transaction, chosen)
          return this.answer(identity, pushed, leaseExpiresAt, chosen)
        }
        const winner = (
          await transaction.query(
            `SELECT a.cell_id, a.assignment_epoch, a.lease_expires_at, r.cell_url
             FROM relay_assignments a
             LEFT JOIN relay_edge_host_regions r ON r.user_id = a.user_id AND r.relay_host_id = a.relay_host_id
             WHERE a.user_id = ? AND a.relay_host_id = ?`,
            [identity.userId, identity.relayHostId]
          )
        )[0]
        if (!winner || text(winner, 'cell_id') !== EDGE_CELL_ID) {
          // As in moveToEdge: a 'general' move whose absent row a concurrent ask placed on GCE.
          if (options.general) { throw new EdgeMoveDeferredError('not_general') }
          throw new EdgeMoveBusyError()
        }
        return this.answer(
          identity,
          integer(winner, 'assignment_epoch'),
          integer(winner, 'lease_expires_at'),
          this.allowedFrontDoor(winner.cell_url)
        )
      }
      if (text(row, 'cell_id') === EDGE_CELL_ID) {
        const rowEpoch = integer(row, 'assignment_epoch')
        const recordRow = (
          await transaction.query(
            `SELECT cell_url, pending_epoch, pending_cell_url FROM relay_edge_host_regions
             WHERE user_id = ? AND relay_host_id = ?`,
            [identity.userId, identity.relayHostId]
          )
        )[0]
        const pendingEpoch =
          recordRow?.pending_epoch === null || recordRow?.pending_epoch === undefined ? undefined : integer(recordRow, 'pending_epoch')
        // Before a pending switch is finished: that push sends no devices, so over another account's
        // object it would leave that account's data under this one. Above the pending epoch too.
        // A pending switch is always checked, however old the row's last ask: finishing it would
        // otherwise push above another account's epoch without wiping that account's data.
        const displaced = await this.displacedBy(transaction, identity, row, now, pendingEpoch !== undefined, verdict)
        if (displaced !== undefined) {
          // Origin as the sticky rule below: only a real reconnect takes the route's choice.
          const recorded = this.allowedFrontDoor(recordRow?.cell_url)
          const target = route.switchable ? chosen : recorded
          const pushed = await this.reclaim(
            transaction,
            identity,
            Math.max(rowEpoch, pendingEpoch ?? 0, displaced, mapFloor) + 1,
            leaseExpiresAt,
            now,
            region,
            { viaFrontDoor: placeApac }
          )
          await record(transaction, target)
          return this.answer(identity, pushed, leaseExpiresAt, target)
        }
        if (pendingEpoch !== undefined && pendingEpoch > rowEpoch) {
          // A switch whose push was (or may have been) sent: the edge may hold pendingEpoch. Finish
          // it before anything else, whatever this ask's shape: push the same epoch again (answered
          // `applied` or `unchanged`; an edge further ahead is minted above by pushOnto), then commit.
          const target = this.allowedFrontDoor(recordRow?.pending_cell_url)
          await transaction.query(
            `UPDATE relay_assignments SET assignment_epoch = ?, lease_expires_at = ?, last_activity_at = ?
             WHERE user_id = ? AND relay_host_id = ?`,
            [pendingEpoch, leaseExpiresAt, now, identity.userId, identity.relayHostId]
          )
          let pushed: number
          try {
            pushed = await this.pushOnto(transaction, identity, pendingEpoch, region, { devices: false })
          } catch (error) {
            // Not done: answering the row's epoch could be below the edge's. The host re-asks.
            if (error instanceof EdgeMoveDeferredError) { throw new EdgeMoveBusyError() }
            throw error
          }
          await record(transaction, target)
          console.warn(
            JSON.stringify({
              event: 'orca_relay_edge_front_door_switched',
              to: target === undefined ? 'edge' : 'front_door',
              assignmentEpoch: pushed
            })
          )
          return this.answer(identity, pushed, leaseExpiresAt, target)
        }
        // A recorded front door that left the boot list is the edge's own URL (what phones are told).
        const recorded = this.allowedFrontDoor(recordRow?.cell_url)
        // Sticky: only a real reconnect changes origin (route.switchable).
        if (!route.switchable || chosen === recorded) {
          await transaction.query(
            `UPDATE relay_assignments SET lease_expires_at = ?, last_activity_at = ?
             WHERE user_id = ? AND relay_host_id = ?`,
            [leaseExpiresAt, now, identity.userId, identity.relayHostId]
          )
          await record(transaction, recorded, true)
          return this.answer(identity, rowEpoch, leaseExpiresAt, recorded)
        }
        // A switch: leave this transaction with nothing written, record it as pending, then finish it.
        throw new FrontDoorSwitchIntent(Math.max(rowEpoch, mapFloor) + 1, chosen)
      }
      const own = await this.heldUnits(transaction, identity, row, options)
      const epoch = Math.max(integer(row, 'assignment_epoch'), mapFloor) + 1
      await this.writeMove(transaction, identity, epoch, leaseExpiresAt, now, own)
      const pushed = await this.pushOnto(transaction, identity, epoch, region, { viaFrontDoor: placeApac })
      await record(transaction, chosen)
      if (own) { await this.releaseOldCellUnits(transaction, identity, own, now) }
      console.warn(
        JSON.stringify({
          event: 'orca_relay_edge_moved',
          fromCellId: text(row, 'cell_id'),
          assignmentEpoch: pushed,
          ...(viaFrontDoor ? { frontDoor: true } : {}),
          ...(own ? (own.activityId === null ? { staleUnits: true } : { ownControl: true }) : {})
        })
      )
      return this.answer(identity, pushed, leaseExpiresAt, chosen)
    })
  }

  // Units the host's row still holds on its old cell, read under the assignment row lock. None:
  // undefined, and the move goes ahead as always. Only the host's own control, on an ask allowed
  // to take it (options.ownControl): exactly one control unit, backed by exactly one control lease
  // (the activated `control:<cell>:<generation>` or the director's `control-pending:<epoch>`) on
  // the row's cell, and no open migration or region rehome. The move then takes that unit off the
  // old cell (writeMove, releaseOldCellUnits). Anything else (splices, invites, installs,
  // confirmations, migration leases, a unit no lease backs, another lease) defers, as before.
  // Under drain-stale (options.staleOnReserveCells), a row on a reserve-mode cell whose leases are
  // all expired, or absent, moves with its counters dropped.
  private async heldUnits(
    transaction: RelayDatabase,
    identity: Identity,
    row: SqlRow,
    options: EdgeMoveOptions
  ): Promise<OwnControl | undefined> {
    const units = requestUnits(row)
    if (units === 0) { return undefined }
    const ownControlOnly = units === 1 && integer(row, 'reserved_controls') === 1
    const cellId = text(row, 'cell_id')
    const staleCandidate = options.staleOnReserveCells?.has(cellId) === true
    if (!staleCandidate && (!ownControlOnly || options.ownControl !== true)) {
      throw new EdgeMoveDeferredError('units_held', ownControlOnly, heldCounters(row), { candidate: false })
    }
    let leases: SqlRow[]
    try {
      // After the assignment row, as every lease writer locks them (assignment, leases, cell).
      leases = await transaction.queryLocked(
        `SELECT activity_id, activity_kind, cell_id, request_units, expires_at FROM relay_assignment_activity_leases
         WHERE user_id = ? AND relay_host_id = ? ORDER BY activity_id ASC`,
        [identity.userId, identity.relayHostId],
        { failIfUnavailable: true }
      )
    } catch (error) {
      // A busy lease row defers (the ask falls through to today's lanes) rather than answering 503:
      // the host moves on a later ask, and a herd never turns into director 503s.
      if (error instanceof Error && error.message === 'database_lock_unavailable') {
        throw new EdgeMoveDeferredError('units_held', true)
      }
      throw error
    }
    const now = this.now()
    if (staleCandidate && leases.every((lease) => integer(lease, 'expires_at') <= now)) {
      // No live lease backs the counters (none, or only expired ones: the expired-lease sweep skips
      // reserve-mode cells, so they stay), and the cell admits from memory: nothing live on the old
      // cell is counted, so the move takes the host as if the row held no units. The expired lease
      // rows stay as they are.
      await this.deferIfMigrating(transaction, identity)
      return { cellId, assignmentEpoch: integer(row, 'assignment_epoch'), activityId: null, units: 0 }
    }
    const live = leases.filter((lease) => integer(lease, 'expires_at') > now)
    const stale: EdgeStaleDetail = {
      candidate: staleCandidate,
      leases: leases.length,
      liveLeases: live.length,
      liveKinds: [...new Set(live.map((lease) => text(lease, 'activity_kind')))].sort(),
      otherCellLeases: leases.filter((lease) => text(lease, 'cell_id') !== cellId).length
    }
    if (!ownControlOnly || options.ownControl !== true) {
      throw new EdgeMoveDeferredError('units_held', ownControlOnly, heldCounters(row), stale)
    }
    const lease = leases[0]
    if (
      leases.length !== 1 ||
      !lease ||
      text(lease, 'activity_kind') !== 'control' ||
      text(lease, 'cell_id') !== cellId ||
      integer(lease, 'request_units') !== 1
    ) {
      throw new EdgeMoveDeferredError('units_held', true, heldCounters(row), stale)
    }
    await this.deferIfMigrating(transaction, identity)
    return {
      cellId,
      assignmentEpoch: integer(row, 'assignment_epoch'),
      activityId: text(lease, 'activity_id'),
      units: 1
    }
  }

  // A 'drain' judgement's move, re-checked under the assignment row lock (EdgeMoveOptions.drain):
  // the row may have moved, the cell may be admitting again, and a migration with no units left
  // on the row (heldUnits returns early on zero units) must still hold the host.
  private async recheckDrain(
    transaction: RelayDatabase,
    identity: Identity,
    row: SqlRow | undefined,
    drain: NonNullable<EdgeMoveOptions['drain']>
  ): Promise<void> {
    // Already on the edge (a concurrent ask moved it after the judgement): the move's on-edge
    // branch answers it. Deferring would hand an edge row to the later lanes, which re-place it on
    // a cell with no export or fence.
    if (row && text(row, 'cell_id') === EDGE_CELL_ID) { return }
    if (!row || text(row, 'cell_id') !== drain.cellId) { throw new EdgeMoveDeferredError('not_draining') }
    const admission = (
      await transaction.query(
        `SELECT admission_state, roll_isolated_at FROM relay_cell_admission WHERE cell_id = ?`,
        [drain.cellId]
      )
    )[0]
    if (!drain.rule.draining({ cellId: drain.cellId, ...admissionOf(admission) })) {
      throw new EdgeMoveDeferredError('not_draining')
    }
    await this.deferIfMigrating(transaction, identity)
  }

  // A 'general' judgement's move, re-checked under the assignment row lock (EdgeMoveOptions.general),
  // as recheckDrain: the row may have moved (or, judged absent, been placed), the cell may have
  // stopped admitting or started draining, and an open migration or rehome must still hold the host.
  // Returns true for a row already on the edge: the caller answers it there and keeps its recorded
  // region (the concurrent move's), never this judgement's.
  private async recheckGeneral(
    transaction: RelayDatabase,
    identity: Identity,
    row: SqlRow | undefined,
    general: NonNullable<EdgeMoveOptions['general']>
  ): Promise<boolean> {
    // Already on the edge (a concurrent ask moved or placed it there after the judgement): the
    // move's on-edge branch answers it, never the later lanes (they would re-place it on a GCE
    // cell with no export or fence).
    if (row && text(row, 'cell_id') === EDGE_CELL_ID) { return true }
    if (general.cellId === null) {
      if (row) { throw new EdgeMoveDeferredError('not_general') }
    } else {
      if (!row || text(row, 'cell_id') !== general.cellId) { throw new EdgeMoveDeferredError('not_general') }
      const cell = (
        await transaction.query(
          `SELECT ad.admission_state, ad.roll_isolated_at, m.admit_mode
           FROM relay_cell_admission ad
           LEFT JOIN relay_cell_admit_modes m ON m.cell_id = ad.cell_id
           WHERE ad.cell_id = ?`,
          [general.cellId]
        )
      )[0]
      if (!general.rule.general({ cellId: general.cellId, ...admissionOf(cell), admitMode: cell?.admit_mode ?? null })) {
        throw new EdgeMoveDeferredError('not_general')
      }
    }
    await this.deferIfMigrating(transaction, identity)
    return false
  }

  // An open migration or region rehome owns the host's units: the move waits for it.
  private async deferIfMigrating(transaction: RelayDatabase, identity: Identity): Promise<void> {
    const open = await transaction.query(
      `SELECT 1 AS held FROM relay_assignment_migrations
       WHERE user_id = ? AND relay_host_id = ? AND completed_at IS NULL AND aborted_at IS NULL
       UNION ALL
       SELECT 1 AS held FROM relay_region_rehome_attempts
       WHERE user_id = ? AND relay_host_id = ? AND completed_at IS NULL AND aborted_at IS NULL`,
      [identity.userId, identity.relayHostId, identity.userId, identity.relayHostId]
    )
    if (open.length > 0) { throw new EdgeMoveDeferredError('units_held') }
  }

  // The move's row write. With the host's own control (heldUnits) the edge row starts with no units
  // (the edge holds none in Postgres) and the control's lease goes with the move, so a late release
  // or renewal from the old cell finds nothing to decrement: release answers false, renewal and
  // activation see the row on another cell (activity_cell_not_authoritative, wrong_assignment) and
  // the cell closes that control. Its connection reservations at the old epoch are released, as a
  // re-placement does (AssignmentStore.releaseSupersededControlConnectionReservations).
  private async writeMove(
    transaction: RelayDatabase,
    identity: Identity,
    epoch: number,
    leaseExpiresAt: number,
    now: number,
    own: OwnControl | undefined
  ): Promise<void> {
    await transaction.query(
      `UPDATE relay_assignments
       SET cell_id = ?, assignment_epoch = ?, lease_expires_at = ?, last_activity_at = ?
       ${own ? `, reserved_controls = 0, reserved_splices = 0, reserved_invites = 0, pending_installs = 0,
         pending_confirmations = 0, migration_leases = 0` : ''}
       WHERE user_id = ? AND relay_host_id = ?`,
      [EDGE_CELL_ID, epoch, leaseExpiresAt, now, identity.userId, identity.relayHostId]
    )
    if (!own || own.activityId === null) { return }
    await transaction.query(
      `DELETE FROM relay_assignment_activity_leases WHERE user_id = ? AND relay_host_id = ? AND activity_id = ?`,
      [identity.userId, identity.relayHostId, own.activityId]
    )
    // Its capability goes with it (activateControl clears orphans only at the host's next activation).
    await transaction.query(
      `DELETE FROM relay_control_capabilities WHERE user_id = ? AND relay_host_id = ? AND activity_id = ?`,
      [identity.userId, identity.relayHostId, own.activityId]
    )
  }

  // The old cell's share of the unit the move took (heldUnits): its connection reservations at the
  // old epoch, as a re-placement releases them (AssignmentStore.releaseSupersededControlConnectionReservations),
  // then its reservation counter, clamped at zero as every release is. After the edge push, so the
  // contended reservation and cell rows are locked only to the commit, never across the push.
  private async releaseOldCellUnits(
    transaction: RelayDatabase,
    identity: Identity,
    own: OwnControl,
    now: number
  ): Promise<void> {
    await transaction.query(
      `UPDATE relay_control_connection_reservations
       SET state = 'released', released_at = ?, updated_at = ?
       WHERE user_id = ? AND relay_host_id = ? AND cell_id = ? AND assignment_epoch = ? AND state <> 'released'`,
      [now, now, identity.userId, identity.relayHostId, own.cellId, own.assignmentEpoch]
    )
    await transaction.query(
      `UPDATE relay_cells SET reserved_requests =
         CASE WHEN reserved_requests - ? < 0 THEN 0 ELSE reserved_requests - ? END,
         updated_at = ?
       WHERE cell_id = ?`,
      [own.units, own.units, now, own.cellId]
    )
  }

  // A sticky ask of a host whose row names the edge (under that row's lock): the newest epoch at
  // which another account's row for the same relayHostId holds the edge, when it is newer than this
  // row's. The edge object is the host id's alone and epochs only move forward there, so that
  // account's push replaced this one's assignment and every dial at this row's epoch is refused.
  // Undefined otherwise, and outside EDGE_DISPLACED_CHECK_WINDOW_MS unless `always` (no read at all).
  // relay_assignments has no host-id index; relay_edge_host_regions holds a row for every host
  // moved onto the edge and is read through its relay_host_id index, as verifyOnEdge reads it, and
  // the join is by primary key.
  private displacedChecks = { second: -1, used: 0 }

  private async displacedBy(
    transaction: RelayDatabase,
    identity: Identity,
    row: SqlRow,
    now: number,
    always = false,
    verdict?: StickyVerdict
  ): Promise<number | undefined> {
    if (!this.admin) { return undefined }
    if (!always && this.config.stickyVerify === true) {
      return await this.applyStickyVerdict(transaction, identity, row, now, verdict)
    }
    if (!always) {
      if (now - integer(row, 'last_activity_at') > EDGE_DISPLACED_CHECK_WINDOW_MS) { return undefined }
      const second = Math.floor(now / 1000)
      if (this.displacedChecks.second !== second) { this.displacedChecks = { second, used: 0 } }
      if (this.displacedChecks.used >= EDGE_DISPLACED_CHECKS_PER_SECOND) { return undefined }
      this.displacedChecks.used += 1
    }
    // The other account's pending (pushed, maybe uncommitted) epoch counts too: the edge may hold it.
    const newest = (
      await transaction.query(
        `SELECT CASE WHEN r.pending_epoch IS NOT NULL AND r.pending_epoch > a.assignment_epoch
                     THEN r.pending_epoch ELSE a.assignment_epoch END AS assignment_epoch,
                a.last_activity_at AS last_activity_at
         FROM relay_edge_host_regions r
         JOIN relay_assignments a ON a.user_id = r.user_id AND a.relay_host_id = r.relay_host_id
         WHERE r.relay_host_id = ? AND r.user_id <> ? AND a.cell_id = ?
         ORDER BY 1 DESC LIMIT 1`,
        [identity.relayHostId, identity.userId, EDGE_CELL_ID]
      )
    )[0]
    if (!newest || newest.assignment_epoch === null || newest.assignment_epoch === undefined) { return undefined }
    const epoch = integer(newest, 'assignment_epoch')
    if (epoch <= integer(row, 'assignment_epoch')) { return undefined }
    // Not for a pending switch (always): finishing it pushes no devices, so over another account's
    // object it must reclaim (wipe) whatever that account's liveness.
    if (!always && now - integer(newest, 'last_activity_at') < EDGE_DISPLACER_LIVE_MS) { return undefined }
    return epoch
  }


  // ORCA_RELAY_EDGE_STICKY_VERIFY=1: the sticky check reads the edge before the ask's transaction
  // (preVerifySticky), and the verdict is applied under the row lock only if the row still has the
  // epoch it was made for (applyStickyVerdict). Only when the row's own last ask is within
  // EDGE_DISPLACED_CHECK_WINDOW_MS (a refused desktop re-asks within seconds; a healthy one about
  // hourly), and never while the host may be mid-leave or mid-move: a migration lease on the row, a
  // pending switch recorded, or this director's own export within its freeze. (Another director's
  // export can still overlap; its freeze ends on its own within EDGE_EXPORT_FREEZE_MS.)
  //
  // The edge has no read-only status, so it is read with pushes that cannot change a placement:
  // this row's placement at epoch 1, without devices. Edge epochs are positive and only move
  // forward (relay-edge object-store applyAssignment), so that probe answers 'stale' with the edge's
  // epoch for any object above 1, 'unchanged' or 'conflict' for one at 1 (this placement or
  // another), and 'applied' only on an empty object, which then holds this placement with no host
  // data. Only when the edge's epoch equals this row's is the row's own epoch pushed, to learn whose
  // it is; at an equal epoch that push too can only answer 'unchanged' or 'conflict'. The device-less
  // push is never sent above the edge's epoch, where it would apply over another account's data.
  //   edge epoch = row epoch, this placement: verified ('unchanged'; not read again for
  //     EDGE_STICKY_VERIFIED_TTL_MS)
  //   another placement at any epoch (newer, equal, or older: one that arrived after an erase or
  //     sweep, possibly live): 'held'
  //   empty, or this placement at epoch 1 under a newer row (its own leftover): 'wipe'
  // Any edge error or timeout answers the row as today and writes nothing.
  private stickyChecks = { second: -1, used: 0 }
  private verifyCalls = 0
  private readonly stickyVerified = new Map<string, { epoch: number; at: number }>()
  private readonly ownExports = new Map<string, number>()
  readonly stickyCounters = new StickyVerifyCounters(() => this.now())

  // One edge call of the sticky check (EDGE_STICKY_VERIFY_PER_SECOND counts calls, not checks).
  private takeStickyCall(now: number): boolean {
    const second = Math.floor(now / 1000)
    if (this.stickyChecks.second !== second) { this.stickyChecks = { second, used: 0 } }
    if (this.stickyChecks.used >= EDGE_STICKY_VERIFY_PER_SECOND) {
      this.stickyCounters.record('budget_skip')
      return false
    }
    this.stickyChecks.used += 1
    return true
  }

  private async preVerifySticky(
    identity: Identity,
    push: { region?: RelayRegion; viaFrontDoor?: boolean }
  ): Promise<StickyVerdict | undefined> {
    if (this.config.stickyVerify !== true || !this.admin) { return undefined }
    const admin = this.admin
    const now = this.now()
    const row = (
      await this.database.query(
        `SELECT a.cell_id, a.assignment_epoch, a.last_activity_at, a.migration_leases, r.pending_epoch
         FROM relay_assignments a
         LEFT JOIN relay_edge_host_regions r ON r.user_id = a.user_id AND r.relay_host_id = a.relay_host_id
         WHERE a.user_id = ? AND a.relay_host_id = ?`,
        [identity.userId, identity.relayHostId]
      )
    )[0]
    if (!row || text(row, 'cell_id') !== EDGE_CELL_ID) { return undefined }
    if (now - integer(row, 'last_activity_at') > EDGE_DISPLACED_CHECK_WINDOW_MS) { return undefined }
    const rowEpoch = integer(row, 'assignment_epoch')
    const key = `${identity.userId}\0${identity.relayHostId}`
    const verified = this.stickyVerified.get(key)
    if (verified && verified.epoch === rowEpoch && now - verified.at < EDGE_STICKY_VERIFIED_TTL_MS) { return undefined }
    const exportedAt = this.ownExports.get(identity.relayHostId)
    if (
      integer(row, 'migration_leases') > 0 ||
      (row.pending_epoch !== null && row.pending_epoch !== undefined) ||
      (exportedAt !== undefined && now - exportedAt < EDGE_EXPORT_FREEZE_MS)
    ) {
      this.stickyCounters.record('leave_skip')
      return undefined
    }
    if (this.verifyCalls >= EDGE_STICKY_VERIFY_CONCURRENCY || !this.takeStickyCall(now)) {
      if (this.verifyCalls >= EDGE_STICKY_VERIFY_CONCURRENCY) { this.stickyCounters.record('budget_skip') }
      return undefined
    }
    const probe = (assignmentEpoch: number) =>
      admin.assign(
        {
          ...identity,
          cellId: EDGE_CELL_ID,
          assignmentEpoch,
          locationHint: edgeLocationHint(push.region, push.viaFrontDoor)
        },
        { timeoutMs: EDGE_ADMIN_LOCKED_TIMEOUT_MS }
      )
    const verify = (): undefined => {
      this.stickyCounters.record('unchanged')
      this.stickyVerified.delete(key)
      this.stickyVerified.set(key, { epoch: rowEpoch, at: now })
      if (this.stickyVerified.size > EDGE_STICKY_VERIFIED_MAX) {
        const oldest = this.stickyVerified.keys().next().value
        if (oldest !== undefined) { this.stickyVerified.delete(oldest) }
      }
      return undefined
    }
    const wipe = (edgeEpoch: number): StickyVerdict => ({ epoch: rowEpoch, kind: 'wipe', floor: Math.max(rowEpoch, edgeEpoch) })
    const held = (edgeEpoch: number): StickyVerdict => ({ epoch: rowEpoch, kind: 'held', floor: Math.max(rowEpoch, edgeEpoch) })
    this.verifyCalls += 1
    try {
      const first = await probe(1)
      if (first.outcome === 'applied') {
        // An empty object: it now holds this placement at epoch 1 with no host data. Reclaimed.
        this.stickyCounters.record('applied')
        return wipe(1)
      }
      if (first.outcome === 'unchanged') {
        // This placement at epoch 1: verified, or this account's own leftover under a newer row.
        return rowEpoch > 1 ? wipe(1) : verify()
      }
      // Another placement, at epoch 1 or at any epoch but this row's: held. One behind this row can
      // only be another account that arrived after an erase or sweep, and it may be live.
      if (first.outcome === 'conflict') { return held(1) }
      const edgeEpoch = first.assignmentEpoch
      if (edgeEpoch !== rowEpoch) { return held(edgeEpoch) }
      if (!this.takeStickyCall(now)) { return undefined }
      // Equal epochs: whose? The same epoch again can only answer unchanged or conflict, unless the
      // object changed meanwhile (then whatever it answers is read the same way).
      const same = await probe(rowEpoch)
      if (same.outcome === 'unchanged') { return verify() }
      if (same.outcome === 'applied') {
        this.stickyCounters.record('applied')
        return wipe(rowEpoch)
      }
      return held(same.assignmentEpoch)
    } catch (error) {
      if (error instanceof EdgeAdminUnavailableError) {
        this.stickyCounters.record('edge_unreachable')
        return undefined
      }
      throw error
    } finally {
      this.verifyCalls -= 1
    }
  }

  // Under the ask's row lock: the verdict counts only for the epoch it was made at (a move meanwhile
  // pushed a newer placement with its own devices). The epoch floor to reclaim above, or undefined.
  private async applyStickyVerdict(
    transaction: RelayDatabase,
    identity: Identity,
    row: SqlRow,
    now: number,
    verdict: StickyVerdict | undefined
  ): Promise<number | undefined> {
    if (!verdict || verdict.epoch !== integer(row, 'assignment_epoch')) { return undefined }
    // Other accounts recorded on the edge for this host id, through relay_host_id's index: their
    // newest epoch (a pending one counts) and their latest ask.
    const other = (
      await transaction.query(
        `SELECT MAX(CASE WHEN r.pending_epoch IS NOT NULL AND r.pending_epoch > a.assignment_epoch
                         THEN r.pending_epoch ELSE a.assignment_epoch END) AS assignment_epoch,
                MAX(a.last_activity_at) AS last_activity_at
         FROM relay_edge_host_regions r
         JOIN relay_assignments a ON a.user_id = r.user_id AND a.relay_host_id = r.relay_host_id
         WHERE r.relay_host_id = ? AND r.user_id <> ? AND a.cell_id = ?`,
        [identity.relayHostId, identity.userId, EDGE_CELL_ID]
      )
    )[0]
    const otherLast = other?.last_activity_at
    if (
      verdict.kind === 'held' &&
      otherLast !== null && otherLast !== undefined &&
      now - integer(other!, 'last_activity_at') < EDGE_STICKY_HOLDER_LIVE_MS
    ) {
      this.stickyCounters.record('live_other_skip')
      return undefined
    }
    this.stickyCounters.record('reclaim_wipe')
    const otherEpoch = other?.assignment_epoch === null || other?.assignment_epoch === undefined ? 0 : integer(other, 'assignment_epoch')
    return Math.max(verdict.floor, otherEpoch)
  }

  // Exports this director made, so the sticky check never lifts their freeze mid-leave.
  private noteOwnExport(relayHostId: string): void {
    const now = this.now()
    for (const [host, at] of this.ownExports) {
      if (now - at >= EDGE_EXPORT_FREEZE_MS) { this.ownExports.delete(host) }
    }
    this.ownExports.set(relayHostId, now)
  }

  // Takes the edge object back for this account (displacedBy), as the edge-native director does
  // for an ask from another account: a strictly newer epoch, and the object's host data void. The
  // push carries an empty device set, which replaces the other account's devices and invites. Not
  // this account's Postgres set: its devices lived on the edge, were lost when the other account's
  // push replaced them, and revokes made there are unknown, so (as skipExport does) its Postgres
  // rows are removed rather than resurrected, in this transaction, and its phones pair again.
  // Without devices the object would keep the other account's credentials under this assignment.
  // Any push failure is busy, never deferred: today's path would answer the refused epoch again.
  private async reclaim(
    transaction: RelayDatabase,
    identity: Identity,
    epoch: number,
    leaseExpiresAt: number,
    now: number,
    region: RelayRegion | undefined,
    options: { viaFrontDoor?: boolean } = {}
  ): Promise<number> {
    await transaction.query(
      `UPDATE relay_assignments SET assignment_epoch = ?, lease_expires_at = ?, last_activity_at = ?
       WHERE user_id = ? AND relay_host_id = ?`,
      [epoch, leaseExpiresAt, now, identity.userId, identity.relayHostId]
    )
    const removed = await transaction.query(
      `DELETE FROM relay_devices WHERE user_id = ? AND relay_host_id = ? RETURNING relay_device_id`,
      [identity.userId, identity.relayHostId]
    )
    let pushed: number
    try {
      // The delete above leaves pushOnto's device read empty: the push wipes the object's host data.
      pushed = await this.pushOnto(transaction, identity, epoch, region, options)
    } catch (error) {
      if (error instanceof EdgeMoveDeferredError) { throw new EdgeMoveBusyError() }
      throw error
    }
    console.warn(
      JSON.stringify({ event: 'orca_relay_edge_reclaimed', assignmentEpoch: pushed, devicesRemoved: removed.length })
    )
    return pushed
  }

  // Pushes the row just written (epoch `epoch`, still uncommitted) with the host's devices. An edge
  // that already holds a newer or different epoch (an earlier push whose move never committed)
  // names it; the row is re-minted above it once. Any failure rolls the move back (503, retry).
  private async pushOnto(
    transaction: RelayDatabase,
    identity: Identity,
    epoch: number,
    region: RelayRegion | undefined,
    options: { viaFrontDoor?: boolean; devices?: boolean } = {}
  ): Promise<number> {
    if (!this.admin) return epoch
    // Without devices (an epoch bump of a host already on the edge): the edge keeps its own set,
    // which is the source of truth while the host is there.
    const devices =
      options.devices === false
        ? undefined
        : (
            await transaction.query(
              `SELECT ${DEVICE_COLUMNS.join(', ')} FROM relay_devices
               WHERE user_id = ? AND relay_host_id = ? ORDER BY relay_device_id`,
              [identity.userId, identity.relayHostId]
            )
          ).map(deviceRow)
    let assignmentEpoch = epoch
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let result
      try {
        result = await this.lockedAssign({
          ...identity,
          cellId: EDGE_CELL_ID,
          assignmentEpoch,
          ...(devices === undefined ? {} : { devices }),
          locationHint: edgeLocationHint(region, options.viaFrontDoor)
        })
      } catch (error) {
        if (error instanceof EdgeAdminUnavailableError) throw new EdgeMoveDeferredError('push_failed')
        throw error
      }
      if (result.outcome === 'applied' || result.outcome === 'unchanged') return assignmentEpoch
      assignmentEpoch = Math.max(assignmentEpoch, result.assignmentEpoch) + 1
      await transaction.query(
        `UPDATE relay_assignments SET assignment_epoch = ? WHERE user_id = ? AND relay_host_id = ?`,
        [assignmentEpoch, identity.userId, identity.relayHostId]
      )
    }
    throw new EdgeMoveDeferredError('push_failed')
  }

  // A push made under the row lock. Past lockedCallsMax in flight the move is deferred at
  // once rather than adding another row lock held on a slow edge.
  private async lockedAssign(body: EdgeAssignBody): Promise<EdgeAssignResult> {
    if (!this.admin) throw new Error('relay_edge_admin_missing')
    if (this.lockedCalls >= this.lockedCallsMax) { throw new EdgeMoveDeferredError('edge_busy') }
    this.lockedCalls += 1
    try {
      return await this.admin.assign(body, { timeoutMs: EDGE_ADMIN_LOCKED_TIMEOUT_MS })
    } finally {
      this.lockedCalls -= 1
    }
  }

  // A leave that found the desktop live on the edge (EdgeHostLiveError) and is not needed now: answer
  // the host's edge row, as an ask inside the cohort would (lease refreshed, epoch unchanged, so the
  // edge accepts it). Null when that is not safe, and the caller keeps today's 503: the row is
  // locked by another director, is no longer on the edge, or has a front-door switch pending (the
  // edge may already hold the pending epoch, above the row's).
  async stayOnEdge(identity: Identity): Promise<RelayAssignment | null> {
    if (!this.seeded) { return null }
    const now = this.now()
    const leaseExpiresAt = now + ASSIGNMENT_LIMITS.activityLeaseMs
    return await this.database.transaction(async (transaction) => {
      let rows: SqlRow[]
      try {
        rows = await transaction.queryLocked(
          `SELECT cell_id, assignment_epoch FROM relay_assignments WHERE user_id = ? AND relay_host_id = ?`,
          [identity.userId, identity.relayHostId],
          { failIfUnavailable: true }
        )
      } catch (error) {
        if (error instanceof Error && error.message === 'database_lock_unavailable') { return null }
        throw error
      }
      const row = rows[0]
      if (!row || text(row, 'cell_id') !== EDGE_CELL_ID) { return null }
      const region = (
        await transaction.query(
          `SELECT cell_url, pending_epoch FROM relay_edge_host_regions WHERE user_id = ? AND relay_host_id = ?`,
          [identity.userId, identity.relayHostId]
        )
      )[0]
      if (region && region.pending_epoch !== null && region.pending_epoch !== undefined) { return null }
      await transaction.query(
        `UPDATE relay_assignments SET lease_expires_at = ?, last_activity_at = ?
         WHERE user_id = ? AND relay_host_id = ?`,
        [leaseExpiresAt, now, identity.userId, identity.relayHostId]
      )
      const frontDoor = this.config.frontDoorUrls === undefined ? undefined : this.allowedFrontDoor(region?.cell_url)
      return this.answer(identity, integer(row, 'assignment_epoch'), leaseExpiresAt, frontDoor)
    })
  }

  // A host on the edge is about to be placed elsewhere (cohort off, rollback): first take its
  // devices back. The edge refuses while the desktop is connected and otherwise freezes the host
  // (30 s), so nothing changes after the snapshot. Returns false when the host is not on the edge.
  async leaveEdge(identity: Identity): Promise<boolean> {
    if (!this.seeded || !this.admin) return false
    const row = (
      await this.database.query(
        `SELECT cell_id FROM relay_assignments WHERE user_id = ? AND relay_host_id = ?`,
        [identity.userId, identity.relayHostId]
      )
    )[0]
    if (!row || text(row, 'cell_id') !== EDGE_CELL_ID) return false
    // The edge is known dead (director/edge.json): no export to wait for.
    if (this.config.control?.().mode === 'down') return await this.skipExport(identity, 'mode_down')
    let exported
    if (this.config.stickyVerify === true) { this.noteOwnExport(identity.relayHostId) }
    try {
      exported = await this.admin.exportHost(identity.relayHostId)
    } catch (error) {
      if (!(error instanceof EdgeAdminUnavailableError)) throw error
      const now = this.now()
      // Only continuous failures count: a gap longer than EDGE_EXPORT_FAILURE_GAP_MS (desktops retry
      // every 2 s) starts the clock again, so one old failure cannot skip an export on its own.
      if (this.exportLastFailureAt === undefined || now - this.exportLastFailureAt > EDGE_EXPORT_FAILURE_GAP_MS) {
        this.exportFailingSince = now
      }
      this.exportLastFailureAt = now
      const failingForMs = now - (this.exportFailingSince ?? now)
      if (failingForMs < (this.config.exportSkipAfterMs ?? EDGE_EXPORT_SKIP_AFTER_MS)) throw new EdgeMoveBusyError()
      // The edge has been unreachable too long: place the host anyway rather than refusing every
      // ask until the edge is back.
      return await this.skipExport(identity, error.message, failingForMs)
    }
    this.exportFailingSince = undefined
    this.exportLastFailureAt = undefined
    if (exported.outcome === 'busy') { throw new EdgeHostLiveError() }
    // An object with no assignment never held this host's data (or was erased): keep Postgres.
    if (!exported.assignment) return true
    const devices = exported.devices.map((device) => {
      const parsed = ExportedDeviceSchema.parse(device)
      if (parsed.user_id !== identity.userId || parsed.relay_host_id !== identity.relayHostId) {
        throw new Error('relay_edge_export_foreign_device')
      }
      return parsed
    })
    // The edge is the source of truth while the host is there: replace, so revokes carry over.
    await this.database.transaction(async (transaction) => {
      await transaction.query(`DELETE FROM relay_devices WHERE user_id = ? AND relay_host_id = ?`, [
        identity.userId,
        identity.relayHostId
      ])
      for (const device of devices) {
        await transaction.query(
          `INSERT INTO relay_devices (${DEVICE_COLUMNS.join(', ')})
           VALUES (${DEVICE_COLUMNS.map(() => '?').join(', ')})`,
          DEVICE_COLUMNS.map((column) => device[column])
        )
      }
    })
    console.warn(JSON.stringify({ event: 'orca_relay_edge_exported', devices: devices.length }))
    return true
  }

  // The host leaves without the edge's copy of its devices. The edge was their source of truth and
  // revokes made there are unknown, so the Postgres rows are removed rather than resurrected: its
  // phones pair again. Logs a count only.
  private async skipExport(identity: Identity, reason: string, failingForMs?: number): Promise<true> {
    const removed = await this.database.query(
      `DELETE FROM relay_devices WHERE user_id = ? AND relay_host_id = ? RETURNING relay_device_id`,
      [identity.userId, identity.relayHostId]
    )
    console.warn(
      JSON.stringify({
        event: 'orca_relay_edge_export_skipped',
        reason,
        ...(failingForMs === undefined ? {} : { failingForMs }),
        devicesRemoved: removed.length
      })
    )
    return true
  }

  // After the host left: tell the edge where it went, so its phones get WRONG_CELL (re-resolve)
  // rather than HOST_OFFLINE. Until it lands the edge's freeze does the same; one that does not land
  // is recorded for the evacuation sweep to retry (edge-relay-fence.ts).
  async fenceAway(identity: Identity, cellId: string, assignmentEpoch: number): Promise<boolean> {
    if (!this.admin) return true
    // Off the edge: its region record goes (the sweep reads only hosts on the edge anyway).
    await this.database
      .query(`DELETE FROM relay_edge_host_regions WHERE user_id = ? AND relay_host_id = ?`, [
        identity.userId,
        identity.relayHostId
      ])
      .catch((error: unknown) =>
        console.warn(
          JSON.stringify({
            event: 'orca_relay_edge_region_forget_failed',
            reason: error instanceof Error ? error.message : 'unknown'
          })
        )
      )
    // An edge whose exports are failing (or that is marked down) gets one try, so a skipped export
    // is not slowed further.
    const down = this.exportFailingSince !== undefined || this.config.control?.().mode === 'down'
    const attempts = down ? 1 : 3
    return await fenceEdge(this.database, this.admin, { ...identity, cellId, assignmentEpoch }, attempts, this.now())
  }

  private answer(identity: Identity, assignmentEpoch: number, leaseExpiresAt: number, frontDoor?: string): RelayAssignment {
    return {
      ...identity,
      cellId: EDGE_CELL_ID,
      cellUrl: frontDoor ?? this.config.cellUrl,
      assignmentEpoch,
      leaseExpiresAt
    }
  }
}

function heldCounters(row: SqlRow): EdgeHeldCounters {
  return {
    controls: integer(row, 'reserved_controls'),
    splices: integer(row, 'reserved_splices'),
    invites: integer(row, 'reserved_invites'),
    installs: integer(row, 'pending_installs'),
    confirmations: integer(row, 'pending_confirmations'),
    migrationLeases: integer(row, 'migration_leases')
  }
}

function requestUnits(row: SqlRow): number {
  return (
    integer(row, 'reserved_controls') +
    2 * integer(row, 'reserved_splices') +
    integer(row, 'reserved_invites') +
    integer(row, 'pending_installs') +
    integer(row, 'pending_confirmations') +
    integer(row, 'migration_leases')
  )
}

function deviceRow(row: SqlRow): EdgeDeviceRow {
  const out: Record<string, unknown> = {}
  for (const column of DEVICE_COLUMNS) {
    const value = row[column]
    out[column] =
      value === null || value === undefined
        ? null
        : NUMERIC_DEVICE_COLUMNS.has(column)
          ? integer(row, column)
          : value
  }
  return out as EdgeDeviceRow
}

function integer(row: SqlRow, field: string): number {
  const value = Number(row[field])
  if (!Number.isSafeInteger(value)) throw new Error(`invalid_${field}`)
  return value
}

function text(row: SqlRow, field: string): string {
  const value = row[field]
  if (typeof value !== 'string') throw new Error(`invalid_${field}`)
  return value
}
