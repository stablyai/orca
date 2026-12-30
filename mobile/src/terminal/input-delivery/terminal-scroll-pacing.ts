import { TERMINAL_ORDERED_INPUT_WINDOW } from '../../../../src/shared/terminal/input/terminal-ordered-input'
import { isScrollInput, type Owner } from './mobile-terminal-input-owner'

// Claude drops wheel acceleration at roughly 40 ms between reports.
const TARGET_INTERVAL_MS = 32
// OpenCode redraws more bytes per send. Six intervals per 320 ms preserved distance on a 125 kb/s link.
const OPEN_CODE_INTERVAL_MS = 54
const OPEN_CODE_MIN_WINDOW = 7
const MAX_SCROLL_WINDOW = 12

export function recordTerminalInputLatency(owner: Owner, elapsedMs: number): void {
  if (elapsedMs < 0) {
    return
  }
  const baseline = owner.baselineMs ?? elapsedMs
  const recent = owner.latencyMs ?? elapsedMs
  // Age out the best round trip slowly so a growing reply queue cannot buy more slots.
  owner.baselineMs = Math.min(elapsedMs, baseline + (elapsedMs - baseline) / 32)
  owner.latencyMs = recent + (elapsedMs - recent) / 4
}

export function clearScrollTimer(owner: Owner): void {
  if (owner.scrollTimer !== undefined) {
    clearTimeout(owner.scrollTimer)
    owner.scrollTimer = undefined
  }
}

export function canDispatchScroll(
  owner: Owner,
  inFlight: number,
  now: number,
  wake: () => void
): boolean {
  const latency = owner.latencyMs ?? 0
  const openCode = owner.pending[0].callers[0]?.options.openCodeScroll
  const target = openCode ? OPEN_CODE_INTERVAL_MS : TARGET_INTERVAL_MS
  const minimum = openCode ? OPEN_CODE_MIN_WINDOW : TERMINAL_ORDERED_INPUT_WINDOW
  const queued = latency - (owner.baselineMs ?? 0) > TARGET_INTERVAL_MS / 2
  const scrollWindow = queued
    ? minimum
    : Math.min(MAX_SCROLL_WINDOW, Math.max(minimum, 1 + Math.round(latency / target)))
  // Flush the last wheel batch ahead of a waiting key or pointer release without reordering it.
  const flush = owner.pending.length > 1 && !isScrollInput(owner.pending[1].kind)
  if (inFlight >= (flush ? MAX_SCROLL_WINDOW + 1 : scrollWindow)) {
    return false
  }
  // Spread reports over a round trip, leaving a slot for reply jitter.
  const interval = Math.min(100, Math.ceil(latency / (scrollWindow - 1)))
  const elapsed = now - (owner.lastScrollSentAt ?? -Infinity)
  if (!flush && elapsed >= 0 && elapsed < interval) {
    owner.scrollTimer ??= setTimeout(() => {
      owner.scrollTimer = undefined
      wake()
    }, interval - elapsed)
    return false
  }
  clearScrollTimer(owner)
  owner.lastScrollSentAt = now
  return true
}
