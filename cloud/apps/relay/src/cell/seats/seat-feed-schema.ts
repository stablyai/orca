import { z } from 'zod'

// Lenient on purpose: a newer cell may add fields or change kinds.
const SeatChangeSchema = z.object({
  seq: z.number().int().nonnegative(),
  kind: z.string(),
  userId: z.string(),
  relayHostId: z.string(),
  epoch: z.number().int(),
  generation: z.number().int(),
  state: z.string().optional(),
  closeCode: z.number().int().optional(),
  // On `reserve`, and on the join a booking admitted.
  reservedBy: z.string().optional(),
  at: z.number()
})
const RecentlyLeftSchema = z.object({
  userId: z.string(),
  relayHostId: z.string(),
  epoch: z.number().int(),
  closeCode: z.number().int().optional(),
  at: z.number()
})
const SeatSchema = z.object({
  userId: z.string(),
  relayHostId: z.string(),
  epoch: z.number().int(),
  generation: z.number().int(),
  state: z.string(),
  joinedAt: z.number()
})
export const SeatFeedSchema = z.object({
  v: z.literal(1),
  cellId: z.string(),
  incarnation: z.string().min(1),
  seq: z.number().int().nonnegative(),
  at: z.number(),
  draining: z.boolean().optional(),
  counts: z
    .object({
      // Seats in the cell's own log, under the same generation rule: equals the map exactly.
      seats: z.number().int().nonnegative(),
      // Drops at the start of a close handshake, up to ~30 s before the leave lands.
      controls: z.number().int().nonnegative(),
      // Live bookings, every unit the cell's ledger counts, and its placement ceiling.
      bookings: z.number().int().nonnegative(),
      units: z.number().int().nonnegative(),
      ceiling: z.number().int().nonnegative()
    })
    .partial()
    .optional(),
  intake: z
    .object({ perSec: z.number().nonnegative(), burst: z.number(), tokens: z.number() })
    .optional(),
  flagsApplied: z
    .object({
      generation: z.union([z.string(), z.number()]),
      flags: z.record(z.string(), z.unknown())
    })
    .optional(),
  // Effective reserve persists while flip-back leases controls; raw mode reports dead-man db immediately. Older images omit both.
  admitModeEffective: z.enum(['db', 'reserve']).optional(),
  // Switch file and dead-man only, without the flip back: db the moment the cell trips.
  admitModeRaw: z.enum(['db', 'reserve']).optional(),
  changes: z.array(SeatChangeSchema).optional(),
  // The cell cut the page (2,000 changes); poll again at once.
  more: z.boolean().optional(),
  full: z.array(SeatSchema).optional(),
  // With `full`: the cell's leavers of the last 10 minutes.
  recentlyLeft: z.array(RecentlyLeftSchema).optional()
})
export type SeatFeedResponse = z.infer<typeof SeatFeedSchema>
