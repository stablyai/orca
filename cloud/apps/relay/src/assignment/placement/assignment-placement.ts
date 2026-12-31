import { RELAY_DEFAULT_REGION, type RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import {
  ASSIGNMENT_LOCK_RETRY_DEADLINE_MS,
  type CellInventoryLockMode,
  waitForAssignmentLockRetry
} from '../assignment-locks.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type {
  AssignedRelayAssignment,
  AssignmentIdentity,
  AssignOptions,
  RelayAssignment
} from '../assignment-types.js'
import { assignOnce } from './assignment-transaction.js'
import { ROLL_ISOLATED_ADMISSION } from './pinned-cell-admission.js'
import {
  AssignmentCapacityExhausted,
  AssignmentInventoryLockUnavailable,
  type AssignmentInventoryScope,
  AssignmentInventoryScopeChanged,
  AssignmentIsolatedTierExhausted,
  AssignmentRegionFull
} from './placement-inventory-scope.js'
import { assignStickyWithLockRetry } from './sticky-assignment.js'
import { ReservePaceError } from '../reserve-placement/reserve-assignment.js'

export class AssignmentPlacement {
  private assignmentTail: Promise<void> = Promise.resolve()

  constructor(private readonly context: AssignmentStoreContext) {}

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
    if (sticky && !('isolatedFrom' in sticky)) {
      return sticky
    }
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
    if (booked) {
      return booked
    }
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
      if (!(error instanceof AssignmentRegionFull)) {
        throw error
      }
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
        return await assignOnce({
          context: this.context,
          identity,
          inventoryScope,
          lockMode,
          preferredRegion,
          placementRegion,
          epochFloor,
          hostRequested,
          keepRegion
        })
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
}
