import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import { type CellRow, integer } from './assignment-rows.js'
import type { SqlRow } from '../database/database.js'

export type AssignmentIdentity = { userId: string; relayHostId: string }

export type RelayAssignment = AssignmentIdentity & {
  cellId: string
  cellUrl: string
  assignmentEpoch: number
  leaseExpiresAt: number
  region?: RelayRegion
}

// `placed`: this assign minted the answer (a new epoch or a reserve booking); absent for the existing row.
export type AssignedRelayAssignment = RelayAssignment & { placed?: true }

// Set only by reconnect verification, for a host whose home cell is isolated for
// a roll right now: its next assign re-places it rather than re-granting the pin.
export type ResolvedRelayAssignment = RelayAssignment & { homeCellRollIsolated?: true }

// Reserve placement inputs, plus whether the host itself asked: only its own request may leave a dead cell.
export type AssignOptions = {
  epochFloor?: number
  placeFresh?: () => Promise<RelayAssignment | null>
  // A reserve cell in the placement region with room: the database lane leaves the region only after it.
  regionReserve?: () => Promise<RelayAssignment | null>
  // No database cell had room anywhere: a reserve seat in either region before the refusal.
  reserveSpill?: (input: {
    skipOwnRegion: boolean
    rowEpoch: number
  }) => Promise<RelayAssignment | null>
  hostRequested?: boolean
}

export function assignmentFromRow(
  identity: AssignmentIdentity,
  row: SqlRow,
  cellRow: CellRow,
  leaseExpiresAt: number
): RelayAssignment {
  return {
    ...identity,
    ...cellRow,
    assignmentEpoch: integer(row, 'assignment_epoch'),
    leaseExpiresAt
  }
}
