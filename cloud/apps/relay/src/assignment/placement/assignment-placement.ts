import {
  ASSIGNMENT_LIMITS,
  mayNormallyReassign
} from '@orca-cloud/relay-contract/assignment-invariants'
import { RELAY_DEFAULT_REGION, type RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import {
  activityCounts,
  assignmentActivity,
  holdsControlLease,
  leaseRequestUnits,
  leaseUnitsByCell,
  requestUnits
} from '../activity/activity-lease-rows.js'
import {
  adjustActivityCount,
  insertPendingControlLease,
  touchAssignment
} from '../activity/activity-lease-writes.js'
import { adjustCellReservation } from '../activity/cell-reservation-units.js'
import { releaseSupersededControlConnectionReservations } from '../activity/control-connection-reservations.js'
import {
  ASSIGNMENT_LOCK_RETRY_DEADLINE_MS,
  assignmentRowOrBusy,
  type CellInventoryLockMode,
  isDatabaseLockUnavailable,
  lockAssignmentActivities,
  lockCellInventory,
  lockControlConnectionReservations,
  lockGeneralCellInventory,
  waitForAssignmentLockRetry
} from '../assignment-locks.js'
import { cellFromRow, type CellRow, integer, relayRegion, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import {
  type AssignedRelayAssignment,
  assignmentFromRow,
  type AssignmentIdentity,
  type AssignOptions,
  type RelayAssignment
} from '../assignment-types.js'
import { cellHasConnectionHeadroom, connectionHeadroomByCell } from './cell-connection-headroom.js'
import {
  cellIsLive,
  cellRegion,
  homeCellUnavailableCause,
  RelayHomeCellUnavailableError
} from './cell-liveness.js'
import {
  assignmentStrandedOnUnservedCell,
  incumbentCellIsolatedForRoll,
  isolatedCellRestartedSinceRoll,
  isolatedIncumbentMayMove,
  readPinnedCellId,
  ROLL_ISOLATED_ADMISSION
} from './pinned-cell-admission.js'
import {
  AssignmentCapacityExhausted,
  AssignmentInventoryLockUnavailable,
  type AssignmentInventoryScope,
  AssignmentInventoryScopeChanged,
  AssignmentIsolatedTierExhausted,
  AssignmentRegionFull,
  type IsolatedReplacementTier,
  lockIsolatedReplacementCells,
  type RetriedAssignmentInventoryScope
} from './placement-inventory-scope.js'
import { recordRegionPreference } from './region-preferences.js'
import { assignStickyWithLockRetry } from './sticky-assignment.js'
import type { PlacementLoadBand } from '../reserve-placement/placement-load-band.js'
import { ReservePaceError } from '../reserve-placement/reserve-assignment.js'
import { cellAdmissionStates } from '../../cell/admission/cell-admission-selector.js'
import { cellHasCommittedFence, deadCellFenceRequirement } from '../../cell/fences/cell-fences.js'
import type { DeadCellVerdict } from '../../cell/seats/cell-poll-reachability.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

export class AssignmentPlacement {
  private assignmentTail: Promise<void> = Promise.resolve()

  constructor(
    private readonly context: AssignmentStoreContext,
    private readonly placementLoadBand?: PlacementLoadBand,
    private readonly deadCellVerdict?: (cellId: string, now: number) => DeadCellVerdict | null
  ) {}

  async assign(
    identity: AssignmentIdentity,
    preferredRegion?: RelayRegion,
    placementRegion: RelayRegion = preferredRegion ?? RELAY_DEFAULT_REGION,
    // Sweep placement keeps pool default; a shorter bounded wait would surface 55P03 as terminal sweep failure.
    lockMode: CellInventoryLockMode = 'request',
    // Reserve placement: a fresh placement may first be booked on a reserve-mode cell, outside any
    // transaction; and a database mint stays above every epoch the director's map knew.
    step5: AssignOptions = {}
  ): Promise<AssignedRelayAssignment> {
    const sticky = await assignStickyWithLockRetry(
      this.context,
      identity,
      lockMode,
      preferredRegion
    )
    if (sticky && !('isolatedFrom' in sticky)) return sticky
    let isolatedFrom = sticky?.isolatedFrom
    // Off a roll-isolated cell: the canary counts the move whichever pool takes it.
    const reservedOn = (reserved: RelayAssignment) => {
      if (isolatedFrom) {
        console.warn(
          JSON.stringify({
            event: 'orca_relay_sticky_replaced_off_isolated_cell',
            fromCellId: isolatedFrom.cellId,
            fromRegion: isolatedFrom.region,
            admissionState: ROLL_ISOLATED_ADMISSION,
            toCellId: reserved.cellId,
            region: reserved.region,
            via: 'reserve'
          })
        )
      }
      return { ...reserved, placed: true as const }
    }
    // A throttled reserve cell is no room, so the drain does not wait on reserve intake.
    const bookReserve = async (book: () => Promise<RelayAssignment | null>) => {
      let reserved: RelayAssignment | null
      try {
        reserved = await book()
      } catch (error) {
        if (!(isolatedFrom && error instanceof ReservePaceError)) {
          throw error
        }
        reserved = null
      }
      return reserved && reservedOn(reserved)
    }
    const booked = step5.placeFresh ? await bookReserve(step5.placeFresh) : null
    if (booked) return booked
    // Serialize placement’s global inventory section locally so bursts do not become NOWAIT storms.
    const placeOnDatabase = async (keepRegion: boolean) =>
      await this.serializeAssignment(
        async () =>
          await this.assignWithLockRetry(
            identity,
            lockMode,
            preferredRegion,
            placementRegion,
            step5.epochFloor ?? 0,
            // Only through the step-5 plan: its floor holds every epoch the map knows for the host.
            step5.hostRequested === true && step5.epochFloor !== undefined,
            keepRegion
          )
      )
    // Its own catch: bookReserve would turn an isolated host's pace into a refusal here.
    const placeOrSpill = async (skipOwnRegion: boolean) => {
      try {
        return await placeOnDatabase(false)
      } catch (error) {
        if (!(error instanceof AssignmentCapacityExhausted) || !step5.reserveSpill) {
          throw error
        }
        const spilled = await step5.reserveSpill({ skipOwnRegion, rowEpoch: error.rowEpoch })
        if (!spilled) {
          throw error
        }
        return reservedOn(spilled)
      }
    }
    const regionReserve = step5.regionReserve
    if (!regionReserve) {
      return await placeOrSpill(false)
    }
    try {
      return await placeOnDatabase(true)
    } catch (error) {
      if (!(error instanceof AssignmentRegionFull)) throw error
      isolatedFrom ??= error.isolatedSource
    }
    return (await bookReserve(regionReserve)) ?? (await placeOrSpill(true))
  }

  private async serializeAssignment<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.assignmentTail
    let release!: () => void
    this.assignmentTail = new Promise((resolve) => (release = resolve))
    await previous
    try {
      return await operation()
    } finally {
      release()
    }
  }

  private async assignWithLockRetry(
    identity: AssignmentIdentity,
    lockMode: CellInventoryLockMode,
    preferredRegion?: RelayRegion,
    placementRegion: RelayRegion = preferredRegion ?? RELAY_DEFAULT_REGION,
    epochFloor = 0,
    hostRequested = false,
    keepRegion = false
  ): Promise<AssignedRelayAssignment> {
    const deadline = Date.now() + ASSIGNMENT_LOCK_RETRY_DEADLINE_MS
    let inventoryScope: AssignmentInventoryScope = 'none'
    while (true) {
      try {
        return await this.assignOnce(
          identity,
          inventoryScope,
          lockMode,
          preferredRegion,
          placementRegion,
          epochFloor,
          hostRequested,
          keepRegion
        )
      } catch (error) {
        if (error instanceof AssignmentInventoryScopeChanged) {
          inventoryScope = 'all'
          continue
        }
        if (error instanceof AssignmentIsolatedTierExhausted) {
          // An in-region reserve cell comes before the other regions.
          if (keepRegion && error.source.region === placementRegion) {
            throw new AssignmentRegionFull(error.source)
          }
          inventoryScope = 'isolated-other-regions'
          continue
        }
        if (!(error instanceof AssignmentInventoryLockUnavailable) || Date.now() >= deadline) {
          throw error
        }
        inventoryScope = error.inventoryScope
      }
      await waitForAssignmentLockRetry(deadline)
    }
  }

  private async assignOnce(
    identity: AssignmentIdentity,
    inventoryScope: AssignmentInventoryScope,
    lockMode: CellInventoryLockMode,
    preferredRegion?: RelayRegion,
    placementRegion: RelayRegion = preferredRegion ?? RELAY_DEFAULT_REGION,
    epochFloor = 0,
    hostRequested = false,
    // Refuse to spill out of placementRegion: AssignmentRegionFull instead.
    keepRegion = false
  ): Promise<AssignedRelayAssignment> {
    const now = this.context.now()
    // An isolated retry takes its tier's rows before anything reassigns this,
    // so a lock timeout there must retry the same tier, not fall to 'all'.
    let retryScope: RetriedAssignmentInventoryScope =
      inventoryScope === 'none' ? 'general' : inventoryScope
    await this.context.reserveModes.reserveModeCells()
    // Return events out of the transaction; stdout cannot roll back failed/retried placements and would inflate canary move counts.
    const outcome = await this.context.database
      .transaction(async (transaction) => {
        const events: string[] = []
        // The retry paths below open with the inventory, so this path takes its
        // host rows before any of them rather than where the others do.
        await lockControlConnectionReservations(transaction, identity, lockMode)
        const isolatedTier: IsolatedReplacementTier =
          inventoryScope === 'isolated-other-regions' ? 'other-regions' : 'same-region'
        const isolatedScope =
          inventoryScope === 'isolated' || inventoryScope === 'isolated-other-regions'
        const isolatedRetrySource = isolatedScope
          ? await readPinnedCellId(transaction, identity)
          : undefined
        let lockedCells =
          inventoryScope === 'all'
            ? await lockCellInventory(transaction, lockMode)
            : inventoryScope === 'general'
              ? await lockGeneralCellInventory(transaction, lockMode)
              : isolatedScope
                ? await lockIsolatedReplacementCells(
                    transaction,
                    isolatedRetrySource,
                    isolatedTier,
                    lockMode
                  )
                : undefined
        const existing = await assignmentRowOrBusy(transaction, identity)
        // Dormant hosts hold no units and need only target locks. Live reserve cells keep activity in memory, so empty rows prove dormancy only once dead.
        const dormant =
          !existing ||
          (mayNormallyReassign(assignmentActivity(existing), now) &&
            !(await this.context.reserveModes.liveReserveCell(
              text(existing, 'cell_id'),
              transaction,
              now
            )))
        retryScope = dormant ? 'general' : isolatedScope ? inventoryScope : 'all'
        if (
          (inventoryScope === 'general' && !dormant) ||
          (isolatedScope &&
            (!existing || dormant || text(existing, 'cell_id') !== isolatedRetrySource))
        ) {
          throw new AssignmentInventoryScopeChanged()
        }
        const activityLeases = await lockAssignmentActivities(transaction, identity, true)
        await recordRegionPreference(transaction, identity, preferredRegion, now)
        let forcedDeadReassignment = false
        let connectionHeadroomReassignment = false
        let strandedReassignment = false
        let isolatedIncumbent: CellRow | undefined
        let isolatedTarget: CellRow | undefined
        let deadReserveSource: { cell: CellRow; verdict: DeadCellVerdict } | undefined
        // Skipping source lock requires no units unbacked by leases; lower drifted counters are rebuilt from retained leases below.
        let sourceRowSkipped = false
        if (existing && !dormant && inventoryScope !== 'all') {
          // Unlocked on purpose: this only chooses which rows to lock. A restore
          // racing it lets one host move off a cell that no longer needed it.
          if (
            requestUnits(existing) <= leaseRequestUnits(activityLeases) &&
            (await isolatedIncumbentMayMove(this.context, transaction, identity, existing, now))
          ) {
            const source = await unlockedCell(transaction, text(existing, 'cell_id'))
            retryScope = isolatedTier === 'same-region' ? 'isolated' : 'isolated-other-regions'
            lockedCells ??= await lockIsolatedReplacementCells(
              transaction,
              source.cellId,
              isolatedTier,
              'nowait'
            )
            isolatedTarget =
              (await this.leastLoadedCell(
                transaction,
                lockedCells,
                source.region,
                isolatedTier === 'same-region' ? 'require' : 'prefer'
              )) ?? undefined
            // Same region full: try the other regions. All full: decide under the
            // all-rows lock, which keeps the pin as before.
            if (!isolatedTarget) {
              if (isolatedTier === 'same-region') throw new AssignmentIsolatedTierExhausted(source)
              throw new AssignmentInventoryScopeChanged()
            }
            isolatedIncumbent = source
            sourceRowSkipped = true
          } else if (isolatedScope) {
            throw new AssignmentInventoryScopeChanged()
          }
        }
        if (existing && !dormant && !sourceRowSkipped) {
          lockedCells ??= await lockCellInventory(transaction, 'nowait')
          const admission = await cellAdmissionStates(transaction)
          const currentRow = lockedCells.find(
            (row) => text(row, 'cell_id') === text(existing, 'cell_id')
          )
          if (!currentRow) throw new Error('assigned_cell_missing')
          const current = cellFromRow(
            currentRow,
            await cellRegion(transaction, text(existing, 'cell_id'))
          )
          // Live existing-only cells rejecting attaches cannot re-pin hosts; dead-cell fencing does not apply to this C3 posture.
          strandedReassignment = await assignmentStrandedOnUnservedCell(
            this.context,
            transaction,
            identity,
            existing,
            now
          )
          const currentIsLive =
            strandedReassignment ||
            !this.context.requireLiveCells ||
            (await cellIsLive(this.context, transaction, current.cellId, now))
          // Drain headroom must not retain an isolated pin; unreachable cells need fencing unless a post-roll restart proves old sockets gone.
          if (
            !strandedReassignment &&
            (await incumbentCellIsolatedForRoll(transaction, identity, existing, now, admission)) &&
            (currentIsLive ||
              (await isolatedCellRestartedSinceRoll(
                this.context,
                transaction,
                current.cellId,
                now
              )))
          ) {
            isolatedTarget =
              (await this.leastLoadedCell(transaction, lockedCells, current.region, 'require')) ??
              undefined
            if (isolatedTarget) {
              isolatedIncumbent = current
            } else {
              // Keep the pin: the host retries its own cell. The narrowed path
              // has already tried every region, or declined because the host
              // holds units no lease backs; the reason string is a log contract.
              events.push(
                JSON.stringify({
                  event: 'orca_relay_sticky_replacement_deferred',
                  reason: 'no_same_region_headroom',
                  cellId: current.cellId,
                  region: current.region
                })
              )
            }
          }
          if (!strandedReassignment && !isolatedIncumbent && currentIsLive) {
            const hadControl = holdsControlLease(
              activityLeases,
              current.cellId,
              integer(existing, 'assignment_epoch')
            )
            // A reserve cell counts its own controls: the pin is returned with no row written,
            // since the sweeps that would release those units skip this cell.
            if (
              !hadControl &&
              (await this.context.reserveModes.mayBeReserveCell(current.cellId, transaction))
            ) {
              return {
                assignment: assignmentFromRow(
                  identity,
                  existing,
                  current,
                  now + ASSIGNMENT_LIMITS.activityLeaseMs
                ),
                events
              }
            }
            const hasConnectionHeadroom =
              hadControl ||
              (await cellHasConnectionHeadroom(this.context, transaction, current.cellId))
            if (hasConnectionHeadroom) {
              const leaseExpiresAt = now + ASSIGNMENT_LIMITS.activityLeaseMs
              if (hadControl) {
                await touchAssignment(transaction, identity, leaseExpiresAt, now)
              } else {
                await adjustCellReservation(this.context, transaction, current.cellId, 1)
                await adjustActivityCount(transaction, identity, 'control', 1, leaseExpiresAt, now)
                await insertPendingControlLease(
                  transaction,
                  identity,
                  current.cellId,
                  integer(existing, 'assignment_epoch'),
                  now
                )
              }
              return {
                assignment: assignmentFromRow(identity, existing, current, leaseExpiresAt),
                events
              }
            }
            if (requestUnits(existing) > 0) {
              throw new Error('relay_connection_headroom_exhausted')
            }
            if (admission.get(current.cellId) !== 'general') {
              throw new Error('relay_connection_headroom_exhausted')
            }
            connectionHeadroomReassignment = true
          }
          // Live isolated cells verify epochs (4409); a post-roll process restart proves the old sockets gone.
          // Without either proof, the dead-cell path still requires fencing.
          if (!strandedReassignment && !connectionHeadroomReassignment && !isolatedIncumbent) {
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
              const cause = await homeCellUnavailableCause(
                this.context,
                transaction,
                current.cellId,
                now
              )
              // A host that lost its control may leave a reserve cell this director proves dead
              // without a fence: nothing re-places a host that did not ask, and a migration's epochs
              // stay fenced. Capped db cells keep the fence: autoheal returns them with their hosts.
              const verdict =
                hostRequested &&
                !fence.pinned &&
                cause === 'unheard' &&
                (await this.context.reserveModes.reserveModeCells(transaction))?.has(
                  current.cellId
                ) === true
                  ? this.deadCellVerdict?.(current.cellId, now)
                  : undefined
              if (!verdict?.dead) throw new RelayHomeCellUnavailableError(current.cellId, cause)
              deadReserveSource = { cell: current, verdict }
            }
            forcedDeadReassignment = true
          }
        }

        // Only a host with no assignment or a dormant one reaches here unlocked.
        lockedCells ??= await lockGeneralCellInventory(transaction, 'nowait')
        // The isolated target was chosen under the same inventory lock, with
        // region required rather than preferred; re-picking here would reopen the
        // cross-region spill it exists to refuse.
        const target =
          isolatedTarget ??
          (await this.leastLoadedCell(
            transaction,
            lockedCells,
            placementRegion,
            keepRegion ? 'require' : 'prefer'
          ))
        if (!target) {
          throw keepRegion
            ? new AssignmentRegionFull()
            : new AssignmentCapacityExhausted(existing ? integer(existing, 'assignment_epoch') : 0)
        }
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
        // Freed leases charge their own cells; retained leases count until release/expiry. Only unbacked units charge the old cell, whose row must then be locked.
        const deletesLeases = forcedDeadReassignment || strandedReassignment
        const keptLeases = deletesLeases ? [] : activityLeases
        if (existing) {
          const unbackedUnits = requestUnits(existing) - leaseRequestUnits(activityLeases)
          if (unbackedUnits > 0) {
            await adjustCellReservation(
              this.context,
              transaction,
              text(existing, 'cell_id'),
              -unbackedUnits
            )
          }
          if (deletesLeases) {
            // Dead/fenced incarnations have no drainable work; stranded leases are unclaimed loop artifacts. Delete them so late expiry cannot decrement replacements.
            for (const [cellId, units] of leaseUnitsByCell(activityLeases)) {
              await adjustCellReservation(this.context, transaction, cellId, -units)
            }
            await transaction.query(
              `DELETE FROM relay_assignment_activity_leases
             WHERE user_id = ? AND relay_host_id = ?`,
              [identity.userId, identity.relayHostId]
            )
          }
        }
        await adjustCellReservation(this.context, transaction, target.cellId, 1)
        // A host that left a reserve-mode cell inside the ledger's lag never reuses an epoch.
        const assignmentEpoch =
          Math.max(existing ? integer(existing, 'assignment_epoch') : 0, epochFloor) + 1
        // Counters follow the leases the host still holds, plus the new control.
        const counts = activityCounts(keptLeases)
        counts.control += 1
        const leaseExpiresAt = now + ASSIGNMENT_LIMITS.activityLeaseMs
        await transaction.query(
          `INSERT INTO relay_assignments
         (user_id, relay_host_id, cell_id, assignment_epoch, lease_expires_at,
          last_activity_at, reserved_controls, reserved_splices, reserved_invites,
          pending_installs, pending_confirmations, migration_leases)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, relay_host_id) DO UPDATE SET
           cell_id = excluded.cell_id,
           assignment_epoch = excluded.assignment_epoch,
           lease_expires_at = excluded.lease_expires_at,
           last_activity_at = excluded.last_activity_at,
           reserved_controls = excluded.reserved_controls,
           reserved_splices = excluded.reserved_splices,
           reserved_invites = excluded.reserved_invites,
           pending_installs = excluded.pending_installs,
           pending_confirmations = excluded.pending_confirmations,
           migration_leases = excluded.migration_leases`,
          [
            identity.userId,
            identity.relayHostId,
            target.cellId,
            assignmentEpoch,
            // Not before a kept lease expires: aggregate expiry keys off this.
            Math.max(leaseExpiresAt, ...keptLeases.map((lease) => integer(lease, 'expires_at'))),
            now,
            counts.control,
            counts.splice,
            counts.invite,
            counts.install,
            counts.confirmation,
            counts.migration
          ]
        )
        if (existing) {
          await releaseSupersededControlConnectionReservations(
            transaction,
            identity,
            text(existing, 'cell_id'),
            integer(existing, 'assignment_epoch'),
            now
          )
        }
        await insertPendingControlLease(transaction, identity, target.cellId, assignmentEpoch, now)
        return {
          assignment: {
            ...identity,
            ...target,
            assignmentEpoch,
            leaseExpiresAt,
            placed: true as const
          },
          events
        }
      })
      .catch((error: unknown) => {
        if (isDatabaseLockUnavailable(error)) {
          throw new AssignmentInventoryLockUnavailable(retryScope)
        }
        throw error
      })
    for (const event of outcome.events) console.warn(event)
    return outcome.assignment
  }

  private async leastLoadedCell(
    database: RelayDatabase,
    // Required: the one caller has already locked the inventory it selects from,
    // and an optional parameter left a second fleet-wide lock reachable here.
    rows: SqlRow[],
    preferredRegion: RelayRegion,
    // Ordinary placement spills globally; isolated incumbents exhaust their own region before a separate cross-region tier.
    regionMode: 'prefer' | 'require' = 'prefer'
  ): Promise<CellRow | null> {
    const regions = new Map(
      (await database.query(`SELECT cell_id, region FROM relay_cell_regions`)).map((row) => [
        text(row, 'cell_id'),
        relayRegion(row, 'region')
      ])
    )
    const admission = await cellAdmissionStates(database)
    const runtimeLoad = this.context.requireLiveCells
      ? new Map(
          (
            await database.query(
              `SELECT cell_id, observed_requests FROM relay_cell_runtime
               WHERE ready = ? AND last_heartbeat_at > ?`,
              [1, this.context.now() - this.context.heartbeatTtlMs]
            )
          ).map((row) => [text(row, 'cell_id'), integer(row, 'observed_requests')])
        )
      : null
    const connectionHeadroom = await connectionHeadroomByCell(this.context, database)
    // The database pool: a reserve-mode cell takes only the bookings it admits itself. Unknown
    // keeps the last set read (stale), not none: placement must not stop with a slow read.
    const reserveCells =
      (await this.context.reserveModes.reserveModeCells(database)) ??
      this.context.reserveModes.lastReadCells ??
      new Set<string>()
    const candidates = rows.filter((row) => {
      const cellId = text(row, 'cell_id')
      return (
        // A reserve cell whose own feed says it admits through the database again (its dead-man
        // tripped, or a flip back finished) takes placements; the census sweeps still skip it.
        (!reserveCells.has(cellId) ||
          this.context.reserveModes.reserveCellAdmitsDatabase(cellId)) &&
        admission.get(cellId) === 'general' &&
        integer(row, 'reserved_requests') < integer(row, 'capacity_requests') &&
        (!runtimeLoad || runtimeLoad.has(cellId)) &&
        connectionHeadroom.get(cellId) !== false
      )
    })
    const loadRatio = (row: SqlRow) =>
      (integer(row, 'reserved_requests') +
        (runtimeLoad?.get(text(row, 'cell_id')) ?? integer(row, 'observed_requests'))) /
      integer(row, 'capacity_requests')
    const ranked = candidates
      .map((row) => ({ row, cellId: text(row, 'cell_id'), loadRatio: loadRatio(row) }))
      .sort(
        (left, right) => left.loadRatio - right.loadRatio || left.cellId.localeCompare(right.cellId)
      )
    const preferred = ranked.filter(
      (candidate) => (regions.get(candidate.cellId) ?? RELAY_DEFAULT_REGION) === preferredRegion
    )
    const pool = regionMode === 'require' || preferred.length > 0 ? preferred : ranked
    const selected = this.placementLoadBand
      ? this.placementLoadBand.pick(pool, this.context.now())
      : pool[0]
    return selected
      ? cellFromRow(selected.row, regions.get(selected.cellId) ?? RELAY_DEFAULT_REGION)
      : null
  }
}

async function unlockedCell(database: RelayDatabase, cellId: string): Promise<CellRow> {
  const row = (await database.query(`SELECT * FROM relay_cells WHERE cell_id = ?`, [cellId]))[0]
  if (!row) throw new Error('assigned_cell_missing')
  return cellFromRow(row, await cellRegion(database, cellId))
}
