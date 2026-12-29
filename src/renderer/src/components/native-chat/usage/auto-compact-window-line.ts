import {
  autoCompactWindowTokens,
  DEFAULT_AUTO_COMPACT_WINDOW
} from '#shared/agent-session/options/auto-compact-window'
import { AUTO_COMPACT_WINDOW_STOPS } from '#shared/native-chat/auto-compact-window-choice'

const STOP_TOKENS = [0, ...AUTO_COMPACT_WINDOW_STOPS] as const

/** The line's stops, left to right: Claude's default, then each offered size. */
export const AUTO_COMPACT_WINDOW_LINE_VALUES: readonly string[] = [
  DEFAULT_AUTO_COMPACT_WINDOW,
  ...AUTO_COMPACT_WINDOW_STOPS.map(String)
]

export const LAST_AUTO_COMPACT_WINDOW_LINE_POSITION = STOP_TOKENS.length - 1

/** Where a value sits on the evenly spaced stops; a size between two stops sits between them. */
export function autoCompactWindowLinePosition(value: string): number {
  const tokens = autoCompactWindowTokens(value)
  if (tokens === null) {
    return 0
  }
  const next = STOP_TOKENS.findIndex((stop) => stop >= tokens)
  if (next === -1) {
    return LAST_AUTO_COMPACT_WINDOW_LINE_POSITION
  }
  const [from, to] = [STOP_TOKENS[next - 1]!, STOP_TOKENS[next]!]
  return next - 1 + (tokens - from) / (to - from)
}
