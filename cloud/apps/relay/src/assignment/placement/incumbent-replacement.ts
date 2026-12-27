import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import { holdsControlLease, requestUnits } from '../activity/activity-lease-rows.js'
import {
  adjustActivityCount,
  insertPendingControlLease,
  touchAssignment
} from '../activity/activity-lease-writes.js'
import { adjustCellReservation } from '../activity/cell-reservation-units.js'
import { type CellRow, integer } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import {
  assignmentFromRow,
  type AssignmentIdentity,
  type RelayAssignment
} from '../assignment-types.js'
import { cellHasConnectionHeadroom } from './cell-connection-headroom.js'
import { homeCellUnavailableCause, RelayHomeCellUnavailableError } from './cell-liveness.js'
import { ROLL_ISOLATED_ADMISSION } from './pinned-cell-admission.js'
import { cellHasCommittedFence, deadCellFenceRequirement } from '../../cell/fences/cell-fences.js'
import type { DeadCellVerdict } from '../../cell/seats/cell-poll-reachability.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

type DeadReserveSource = { cell: CellRow; verdict: DeadCellVerdict }

// Null when the live cell has no room and the idle host may be placed elsewhere.
export async function keepLiveIncumbent(
  context: AssignmentStoreContext,
  transaction: RelayDatabase,
  identity: AssignmentIdentity,
  incumbent: {
    existing: SqlRow
    current: CellRow
    activityLeases: SqlRow[]
    admission: ReadonlyMap<string, string>
    now: number
  }
): Promise<RelayAssignment | null> {
  const { existing, current, activityLeases, admission, now } = incumbent
  const hadControl = holdsControlLease(
    activityLeases,
    current.cellId,
    integer(existing, 'assignment_epoch')
  )
  // A reserve cell counts its own controls: the pin is returned with no row written,
  // since the sweeps that would release those units skip this cell.
  if (!hadControl && (await context.reserveModes.mayBeReserveCell(current.cellId, transaction))) {
    return assignmentFromRow(identity, existing, current, now + ASSIGNMENT_LIMITS.activityLeaseMs)
  }
  const hasConnectionHeadroom =
    hadControl || (await cellHasConnectionHeadroom(context, transaction, current.cellId))
  if (hasConnectionHeadroom) {
    const leaseExpiresAt = now + ASSIGNMENT_LIMITS.activityLeaseMs
    if (hadControl) {
      await touchAssignment(transaction, identity, leaseExpiresAt, now)
    } else {
      await adjustCellReservation(context, transaction, current.cellId, 1)
      await adjustActivityCount(transaction, identity, 'control', 1, leaseExpiresAt, now)
      await insertPendingControlLease(
        transaction,
        identity,
        current.cellId,
        integer(existing, 'assignment_epoch'),
        now
      )
    }
    return assignmentFromRow(identity, existing, current, leaseExpiresAt)
  }
  if (requestUnits(existing) > 0) {
    throw new Error('relay_connection_headroom_exhausted')
  }
  if (admission.get(current.cellId) !== 'general') {
    throw new Error('relay_connection_headroom_exhausted')
  }
  return null
}

export async function requireDeadCellFence(
  context: AssignmentStoreContext,
  transaction: RelayDatabase,
  identity: AssignmentIdentity,
  existing: SqlRow,
  current: CellRow,
  hostRequested: boolean,
  now: number
): Promise<DeadReserveSource | undefined> {
  const fence = await deadCellFenceRequirement(
    transaction,
    identity,
    current.cellId,
    integer(existing, 'assignment_epoch')
  )
  if (
    (fence.capped || fence.pinned) &&
    !(await cellHasCommittedFence(transaction, current.cellId, now))
  ) {
    const cause = await homeCellUnavailableCause(context, transaction, current.cellId, now)
    // A host that lost its control may leave a reserve cell this director proves dead
    // without a fence: nothing re-places a host that did not ask, and a migration's epochs
    // stay fenced. Capped db cells keep the fence: autoheal returns them with their hosts.
    const verdict =
      hostRequested &&
      !fence.pinned &&
      cause === 'unheard' &&
      (await context.reserveModes.reserveModeCells(transaction))?.has(current.cellId) === true
        ? context.deadCellVerdict?.(current.cellId, now)
        : undefined
    if (!verdict?.dead) {
      throw new RelayHomeCellUnavailableError(current.cellId, cause)
    }
    return { cell: current, verdict }
  }
  return undefined
}

export function recordReplacementEvents(
  events: string[],
  target: CellRow,
  deadReserveSource: DeadReserveSource | undefined,
  isolatedIncumbent: CellRow | undefined
): void {
  if (deadReserveSource) {
    events.push(
      JSON.stringify({
        event: 'orca_relay_dead_reserve_cell_host_replaced',
        fromCellId: deadReserveSource.cell.cellId,
        toCellId: target.cellId,
        region: target.region,
        fleetFailing: deadReserveSource.verdict.fleetFailing,
        fleetPolled: deadReserveSource.verdict.fleetPolled,
        regionFailing: deadReserveSource.verdict.regionFailing,
        regionPolled: deadReserveSource.verdict.regionPolled
      })
    )
  }
  if (isolatedIncumbent) {
    // The canary's proof that the fix fired: count these against the
    // drained cell's host count.
    events.push(
      JSON.stringify({
        event: 'orca_relay_sticky_replaced_off_isolated_cell',
        fromCellId: isolatedIncumbent.cellId,
        fromRegion: isolatedIncumbent.region,
        admissionState: ROLL_ISOLATED_ADMISSION,
        toCellId: target.cellId,
        region: target.region
      })
    )
  }
}
