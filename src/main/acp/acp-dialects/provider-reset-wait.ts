// The wait until a provider's usage limit resets, as its notice names it after a reset lead.

// "Resets in", "reset after", "Please retry in" and "retry after" lead the wait.
const RESET_LEAD = /\b(?:resets?|retry)\s+(?:in|after)\s+/gi
// One "2h", "30m0s" or "3 hours, and 5 minutes" part; longer unit names before shorter ones.
const PART =
  /^(\d{1,9}(?:\.\d{1,12})?)\s*(milliseconds?|ms|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])(?:\s*,)?(?:\s*and)?\s*/i
const UNIT_MS: Record<string, number> = { ms: 1, d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 }
const MAX_PARTS = 6

function unitMs(unit: string): number {
  const lower = unit.toLowerCase()
  if (lower === 'ms' || lower.startsWith('milli')) {
    return UNIT_MS.ms
  }
  if (lower.startsWith('mi') || lower === 'm') {
    return UNIT_MS.m
  }
  return UNIT_MS[lower[0]]
}

/** The wait a notice names after its reset lead, in ms; undefined when it names none. */
export function providerResetWaitMs(text: string): number | undefined {
  for (const lead of text.matchAll(RESET_LEAD)) {
    let rest = text.slice(lead.index + lead[0].length)
    let total = 0
    let parts = 0
    for (let part = PART.exec(rest); part && parts < MAX_PARTS; part = PART.exec(rest)) {
      total += Number(part[1]) * unitMs(part[2])
      parts += 1
      rest = rest.slice(part[0].length)
    }
    if (parts > 0 && Number.isFinite(total) && total > 0) {
      return total
    }
  }
  return undefined
}
