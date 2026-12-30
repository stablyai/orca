import { classifyAssignmentLease } from '../../assignment/assignment-lease.js'
import type { RelayAssignmentStore } from '../../assignment/assignment-store.js'
import type { RelayConfig } from '../../config.js'
import type { CellReserveAdmission } from '../../connections/host-session/cell-reserve-admission.js'
import type { HostSessionRegistry } from '../../connections/host-session-registry.js'
import type { RelayConnectionLedger } from '../../connections/relay-connection-ledger.js'
import { defaultIntakePerSec, type CellFlags } from '../control-flags/cell-flags.js'
import type { AppliedControlFlags } from '../control-flags/relay-control-flag-channel.js'
import { CellAdmitEffectiveWriter } from './cell-admit-effective-writer.js'
import { CellReserveBook } from './cell-reserve-book.js'
import {
  RESERVE_DEAD_MAN_BOOT_GRACE_MS,
  ReserveDeadMan,
  reserveDeadManWindowMs
} from './cell-reserve-dead-man.js'

// Well inside the flag channel's 5 s read, so a flip back starts re-registering within ~6 s.
const RESERVE_MODE_WATCH_MS = 1_000

export type CellReserveMode = {
  book: CellReserveBook
  deadMan: ReserveDeadMan
  placementCeiling: number
  // The switch file's mode, unless the dead-man has tripped it back to db.
  admitMode: () => 'db' | 'reserve'
}

export function createCellReserveMode(input: {
  config: RelayConfig
  ledger: RelayConnectionLedger
  placementCeiling: number
  cellFlags?: () => AppliedControlFlags<CellFlags>
  now?: () => number
}): CellReserveMode {
  const { config, ledger, placementCeiling, cellFlags, now } = input
  const book = new CellReserveBook(
    {
      tryReserve: () => ledger.tryReserveBooking(placementCeiling),
      canReserve: () => ledger.canReserveBooking(placementCeiling)
    },
    () => cellFlags?.().flags.intakePerSec ?? defaultIntakePerSec(config.region),
    now
  )
  const deadMan = new ReserveDeadMan(
    config.cellId,
    now,
    reserveDeadManWindowMs(config.cellId),
    undefined,
    RESERVE_DEAD_MAN_BOOT_GRACE_MS
  )
  return {
    book,
    deadMan,
    placementCeiling,
    admitMode: () => {
      const applied = cellFlags?.()
      return applied ? deadMan.mode(applied) : 'db'
    }
  }
}

export function cellReserveAdmission(input: {
  config: RelayConfig
  reserve: CellReserveMode
  databaseShedding: () => boolean
  cellFlags?: () => AppliedControlFlags<CellFlags>
}): CellReserveAdmission {
  const { config, reserve, databaseShedding, cellFlags } = input
  return {
    mode: reserve.admitMode,
    directorContact: () => reserve.deadMan.contact(),
    reregisterInFlight: () => cellFlags?.().flags.reregisterInFlight,
    phonePath: () => cellFlags?.().flags.phonePath ?? 'db',
    ticketEnforce: () => cellFlags?.().flags.ticketCheck === 'enforce',
    dryRunEnabled: () => cellFlags?.().flags.reserveDryRun === true,
    databaseShedding,
    book: reserve.book,
    verifyLease: (lease) =>
      classifyAssignmentLease({
        ...lease,
        key: config.assignmentSigningKey,
        cellId: config.cellId
      })
  }
}

// Expire booking units even with no reserving directors; leaving reserve also re-registers memory controls.
export function startCellReserveModeWatch(input: {
  cellId: string
  cellIncarnation: string
  reserve: CellReserveMode
  sessions: HostSessionRegistry
  assignments: RelayAssignmentStore
  databaseBusy: () => boolean
  cellFlags?: () => AppliedControlFlags<CellFlags>
  now?: () => number
}): void {
  const { cellId, cellIncarnation, sessions, assignments, databaseBusy, cellFlags } = input
  const { book, deadMan, admitMode } = input.reserve
  let applied = admitMode()
  const admitEffective = new CellAdmitEffectiveWriter({
    write: async (mode) =>
      await assignments.recordCellAdmitEffective({ cellId, cellIncarnation, mode }),
    claimTrip: async (slots) =>
      await assignments.claimDeadManTripSlot({ cellId, cellIncarnation, slots }),
    databaseBusy,
    now: input.now ?? Date.now
  })
  setInterval(() => {
    book.sweep()
    const current = admitMode()
    if (applied === 'reserve' && current !== 'reserve') {
      book.clear()
      sessions.reregisterMemoryControls()
    }
    applied = current
    // A booted cell runs db defaults until its first flag read, so it writes nothing until then.
    const held = deadMan.pendingTrip()
    admitEffective.tick(
      current,
      cellFlags?.().flags.admitMode === 'reserve',
      held ? { slots: held.slots, permit: () => deadMan.permit(held.generation) } : null
    )
  }, RESERVE_MODE_WATCH_MS).unref()
}
