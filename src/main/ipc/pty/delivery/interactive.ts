import {
  interactiveOutputCharsByPty,
  lastInputAtByPty
} from '../../../pty/delivery/visibility-state'
import {
  INTERACTIVE_OUTPUT_BUDGET_CHARS,
  INTERACTIVE_OUTPUT_MAX_CHARS,
  INTERACTIVE_OUTPUT_WINDOW_MS,
  INTERACTIVE_REDRAW_MAX_CHARS
} from '../../../pty/delivery/constants'

function isLikelyInteractiveRedraw(data: string): boolean {
  if (data.length <= INTERACTIVE_OUTPUT_MAX_CHARS) {
    return true
  }
  // ANSI repaints are latency-sensitive; plain command output should retain throughput batching.
  return data.length <= INTERACTIVE_REDRAW_MAX_CHARS && data.includes('\x1b[')
}

// A null payload is too large for an interactive redraw and still exhausts the budget.
export function shouldSendInteractiveOutputNow(
  id: string,
  data: string | null,
  now: number
): boolean {
  const lastInputAt = lastInputAtByPty.get(id)
  if (lastInputAt === undefined || now - lastInputAt > INTERACTIVE_OUTPUT_WINDOW_MS) {
    interactiveOutputCharsByPty.delete(id)
    return false
  }
  if (data === null || !isLikelyInteractiveRedraw(data)) {
    interactiveOutputCharsByPty.set(id, INTERACTIVE_OUTPUT_BUDGET_CHARS)
    return false
  }
  const usedChars = interactiveOutputCharsByPty.get(id) ?? 0
  if (usedChars + data.length > INTERACTIVE_OUTPUT_BUDGET_CHARS) {
    interactiveOutputCharsByPty.set(id, INTERACTIVE_OUTPUT_BUDGET_CHARS)
    return false
  }
  interactiveOutputCharsByPty.set(id, usedChars + data.length)
  return true
}
