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
let panelOpen = false
let maximizeToggleHandler: (() => void) | null = null
let maximizeTogglePending = false

/** Spans one open of the panel, mounted or not; ending it drops a toggle the panel never received. */
export function beginFloatingTerminalOpen(): () => void {
  panelOpen = true
  return () => {
    panelOpen = false
    maximizeTogglePending = false
  }
}

export function requestFloatingTerminalMaximizeToggle(): void {
  // A replacement can fail after the panel closed; its fallback must not reach the next open.
  if (!panelOpen) {
    return
  }
  if (maximizeToggleHandler) {
    maximizeToggleHandler()
    return
  }
  maximizeTogglePending = !maximizeTogglePending
}

/** Called by the open panel; runs a toggle asked before it was ready. */
export function registerFloatingTerminalMaximizeToggle(handler: () => void): () => void {
  maximizeToggleHandler = handler
  if (maximizeTogglePending) {
    maximizeTogglePending = false
    handler()
  }
  return () => {
    if (maximizeToggleHandler === handler) {
      maximizeToggleHandler = null
    }
  }
}
