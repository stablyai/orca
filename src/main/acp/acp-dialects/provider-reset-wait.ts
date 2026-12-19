// The wait until a provider's usage limit resets, as its notice names it after a reset lead.

// "Resets in", "reset after", "Please retry in" and "Try again in ~" lead the wait.
const RESET_LEAD = /\b(?:resets? (?:in|after)|(?:retry|try again) in)\s+~?\s*/gi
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

function waitAfterLead(afterLead: string): number | undefined {
  let rest = afterLead
  let total = 0
  let parts = 0
  for (let part = PART.exec(rest); part && parts < MAX_PARTS; part = PART.exec(rest)) {
    total += Number(part[1]) * unitMs(part[2])
    parts += 1
    rest = rest.slice(part[0].length)
  }
  return parts > 0 && Number.isFinite(total) && total > 0 ? total : undefined
}

/** The wait the first parseable reset lead names, in ms; undefined when none names one. */
export function providerResetWaitMs(text: string): number | undefined {
  for (const lead of text.matchAll(RESET_LEAD)) {
    const wait = waitAfterLead(text.slice(lead.index + lead[0].length))
    if (wait !== undefined) {
      return wait
    }
  }
  return undefined
}
