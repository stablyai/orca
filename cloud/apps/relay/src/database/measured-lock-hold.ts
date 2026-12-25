import type { CellInventoryHoldSamples, CellLockHoldSite } from './cell-inventory-hold-samples.js'

export type MeasuredHold = { holdMs: number; site: CellLockHoldSite }

// A transaction that can report how long it held a measured lock before COMMIT.
type HoldMeasuringTransaction = { consumeHold(): MeasuredHold | undefined }

export function recordMeasuredHold(holds: CellInventoryHoldSamples, transaction: unknown): void {
  const hold = (transaction as HoldMeasuringTransaction).consumeHold?.()
  if (hold) {
    holds.record(hold.holdMs, hold.site)
  }
}
