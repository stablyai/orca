/** Claude's auto-compact window: how full the context gets before Claude compacts on its own.
 *  Saved per chat as a launch setting; never part of a message's own choices. */
export const AUTO_COMPACT_WINDOW_OPTION_ID = 'autoCompactWindow'

/** The chat passes nothing: the agent's Arguments and Claude's own settings decide. */
export const DEFAULT_AUTO_COMPACT_WINDOW = 'default'

/** The window Claude tunes for the model, whatever its settings say. */
export const AUTO_AUTO_COMPACT_WINDOW = 'auto'

/** Claude refuses to start below this. */
export const MIN_AUTO_COMPACT_WINDOW_TOKENS = 100_000

/** Claude caps the window at the model's context, so this only rejects typos. */
export const MAX_AUTO_COMPACT_WINDOW_TOKENS = 10_000_000

function inRange(tokens: number): boolean {
  return tokens >= MIN_AUTO_COMPACT_WINDOW_TOKENS && tokens <= MAX_AUTO_COMPACT_WINDOW_TOKENS
}

/** Reads a size as `claude --autocompact` does: `500k`, `1m`, `200000`, or `200` for 200k. */
export function parseAutoCompactWindowTokens(text: string): number | null {
  const match = /^(\d+(?:\.\d+)?)([km]?)$/i.exec(text.trim())
  if (!match) {
    return null
  }
  const amount = Number(match[1])
  const unit = match[2]!.toLowerCase()
  const scale = unit === 'm' ? 1_000_000 : unit === 'k' || amount < 1_000 ? 1_000 : 1
  const tokens = Math.round(amount * scale)
  return inRange(tokens) ? tokens : null
}

/** The one spelling stored and compared for a flag's text; null when Claude would refuse it. */
export function normalizeAutoCompactWindow(text: string): string | null {
  if (text.trim().toLowerCase() === AUTO_AUTO_COMPACT_WINDOW) {
    return AUTO_AUTO_COMPACT_WINDOW
  }
  const tokens = parseAutoCompactWindowTokens(text)
  return tokens === null ? null : String(tokens)
}

/** A value a chat may save, already in its stored spelling. */
export function isSavedAutoCompactWindow(value: string): boolean {
  return value === DEFAULT_AUTO_COMPACT_WINDOW || normalizeAutoCompactWindow(value) === value
}

export function autoCompactWindowTokens(value: string | undefined): number | null {
  return value === undefined ? null : parseAutoCompactWindowTokens(value)
}
