export const TOGGLE_FLOATING_TERMINAL_EVENT = 'orca-toggle-floating-terminal'

// Keep one-shot maximize intent across closed→mounted: the panel’s keyboard handler is absent until App opens it.
let openMaximizedIntentAt: number | null = null

// Expire intent if the panel did not mount within the initiating interaction, preventing surprise maximize on later opens.
const OPEN_MAXIMIZED_INTENT_TTL_MS = 2000

export function requestFloatingTerminalOpenMaximized(): void {
  openMaximizedIntentAt = Date.now()
}

export function consumeFloatingTerminalOpenMaximizedIntent(): boolean {
  if (openMaximizedIntentAt === null) {
    return false
  }
  const requestedAt = openMaximizedIntentAt
  openMaximizedIntentAt = null
  return Date.now() - requestedAt <= OPEN_MAXIMIZED_INTENT_TTL_MS
}

// The open panel owns its maximize state; a toggle asked while its lazy chunk loads waits for it.
let maximizeToggleHandler: (() => void) | null = null
let pendingMaximizeToggleAt: number | null = null

export function requestFloatingTerminalMaximizeToggle(): void {
  if (maximizeToggleHandler) {
    maximizeToggleHandler()
    return
  }
  pendingMaximizeToggleAt = Date.now()
}

/** Called by the open panel; runs a toggle asked before it was ready, within the same TTL. */
export function registerFloatingTerminalMaximizeToggle(handler: () => void): () => void {
  maximizeToggleHandler = handler
  const requestedAt = pendingMaximizeToggleAt
  pendingMaximizeToggleAt = null
  if (requestedAt !== null && Date.now() - requestedAt <= OPEN_MAXIMIZED_INTENT_TTL_MS) {
    handler()
  }
  return () => {
    if (maximizeToggleHandler === handler) {
      maximizeToggleHandler = null
    }
  }
}
