const reasons: Record<string, number> = {}

const restoreDenied: Record<string, number> = {}
export const counters = {
  restoreDenied,
  opened: 0,
  restore: 0,
  writes: 0,
  input: 0,
  firstFits: 0,
  startedStock: 0,
  journal: { flipped: 0, reasons },
  aborted: 0,
  bypassed: 0
}
export const group: { size: number; changed?: () => void } = { size: 0 }
