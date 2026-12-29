import type { SeatFeedResponse } from './seat-feed-schema.js'

// Loss of contact is never evidence the seats are gone: `unverifiable` keeps them.
export type SeatFeedCellStatus = 'pending' | 'live' | 'unverifiable' | 'no-feed'

export type SeatFeedCellState = {
  cellId: string
  status: SeatFeedCellStatus
  incarnation?: string
  seq?: number
  lastAnsweredAt?: number
  lastLiveAt?: number
  lastFailure?: string
  draining?: boolean
  reportedSeats?: number
  reportedControls?: number
  flagsApplied?: SeatFeedResponse['flagsApplied']
  // The incarnation whose feed reported `flagsApplied`.
  flagsIncarnation?: string
  admitModeEffective?: 'db' | 'reserve'
  admitModeRaw?: 'db' | 'reserve'
  // When the answered poll was sent, and the cell's own reserve numbers.
  polledAt?: number
  bookings?: number
  units?: number
  ceiling?: number
  intake?: SeatFeedResponse['intake']
}
