import {
  TERMINAL_ORDERED_INPUT_MAX_BYTES,
  TERMINAL_ORDERED_INPUT_MAX_WAITERS,
  TERMINAL_ORDERED_INPUT_HOST_MAX_BYTES,
  TERMINAL_ORDERED_INPUT_HOST_MAX_WAITERS
} from '../../../../../shared/terminal/input/terminal-ordered-input'

type InputBudget = { pending: number; bytes: number }

export function reserveTerminalInputSequenceBudget(
  session: InputBudget,
  host: InputBudget,
  bytes: number
) {
  if (
    session.pending >= TERMINAL_ORDERED_INPUT_MAX_WAITERS ||
    host.pending >= TERMINAL_ORDERED_INPUT_HOST_MAX_WAITERS ||
    session.bytes + bytes > TERMINAL_ORDERED_INPUT_MAX_BYTES ||
    host.bytes + bytes > TERMINAL_ORDERED_INPUT_HOST_MAX_BYTES
  ) {
    return
  }
  session.pending += 1
  session.bytes += bytes
  host.pending += 1
  host.bytes += bytes
  return () => {
    session.pending -= 1
    session.bytes -= bytes
    host.pending -= 1
    host.bytes -= bytes
  }
}
