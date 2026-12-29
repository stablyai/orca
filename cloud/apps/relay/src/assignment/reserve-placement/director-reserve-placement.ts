import {
  googleMetadataIdentityToken,
  reusedIdentityToken
} from '../../authentication/google-metadata-identity-token.js'
import { CellReserveClient } from '../../cell/reservations/cell-reserve-client.js'
import type { ShadowSeatDirectory } from '../../cell/seats/shadow-seat-directory.js'
import type { ShadowSeatPoller } from '../../cell/seats/shadow-seat-poller.js'
import type { RelayConfig } from '../../config.js'
import type { RelayDatabase } from '../../database/database.js'
import type { RelayAssignmentStore } from '../assignment-store.js'
import { ReserveAssignment } from './reserve-assignment.js'
import { startReserveLedgerMirror } from './reserve-ledger-mirror.js'
import { ReserveLedgerWriter } from './reserve-ledger-writer.js'
import { ReservePlacer } from './reserve-placement.js'
import { ReserveRehome, ReserveRehomeSwitch } from './reserve-rehome.js'

type DirectorReservePlacement = {
  placement: ReserveAssignment | undefined
  rehomeSwitch: ReserveRehomeSwitch | undefined
}

// Only for a director that polls seat feeds: without a map there is nothing to place on.
export function startDirectorReservePlacement(input: {
  config: RelayConfig
  rehomeAudience: string
  database: RelayDatabase
  databaseBusy: () => boolean
  assignments: RelayAssignmentStore
  poller: ShadowSeatPoller
  directorId: string
  now?: () => number
  random?: () => number
}): DirectorReservePlacement {
  const { config, rehomeAudience, assignments, poller, directorId, now, random } = input
  const { directory } = poller
  const mode = config.reservePlacement ?? 'off'
  const rehomePercent = config.reserveRehomePercent ?? 0
  // Only a director that books writes rows, and only for the joins it booked.
  const ledger = mode === 'on' ? new ReserveLedgerWriter(input.database, { now }) : undefined
  const rehomeSwitch =
    mode === 'on' && rehomePercent > 0
      ? new ReserveRehomeSwitch(async () => await assignments.regionRehomeSwitch(), now)
      : undefined
  rehomeSwitch?.start()
  const placement =
    mode === 'off'
      ? undefined
      : new ReserveAssignment({
          mode,
          directory,
          cells: poller.cells,
          startedAt: poller.startedAt,
          placer: new ReservePlacer(now, random),
          client: new CellReserveClient({
            directorId,
            identityToken: reusedIdentityToken(
              () => googleMetadataIdentityToken(rehomeAudience),
              now
            )
          }),
          readRow: async (identity) => await assignments.hostWhereabouts(identity),
          databaseBusy: input.databaseBusy,
          ...(rehomeSwitch
            ? {
                rehome: new ReserveRehome({
                  percent: rehomePercent,
                  switchOpen: (at) => rehomeSwitch.isOpen(at)
                })
              }
            : {}),
          now,
          random
        })
  if (mode !== 'on') {
    warnOfUnplacedReserveCells(directory, mode)
  }
  if (ledger) {
    startReserveLedgerMirror({ writer: ledger, directory, directorId, placement, now, random })
  }
  return { placement, rehomeSwitch }
}

// Warn until dead-man flips back: non-placing directors otherwise strand reserve-cell hosts in memory.
function warnOfUnplacedReserveCells(directory: ShadowSeatDirectory, mode: 'off' | 'dry-run'): void {
  setInterval(() => {
    const cells = directory
      .cellIds()
      .filter((cellId) => directory.admitModeOf(cellId) === 'reserve')
    if (cells.length === 0) {
      return
    }
    console.error(
      JSON.stringify({
        event: 'orca_relay_reserve_placement_off_with_reserve_cells',
        cells,
        placement: mode,
        configured: mode
      })
    )
  }, 60_000).unref()
}
