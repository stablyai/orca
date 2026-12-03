// Expire intents per WebContents so later loads cannot inherit them; consume supports one-shot matches.
export function createWebContentsTimedFlag(defaultDurationMs = 10_000): {
  mark: (webContentsId: number, durationMs?: number) => void
  clear: (webContentsId?: number) => void
  matches: (webContentsId: number, options?: { consume?: boolean }) => boolean
} {
  let state: { webContentsId: number; until: number } | null = null
  return {
    mark(webContentsId, durationMs = defaultDurationMs) {
      state = { webContentsId, until: Date.now() + durationMs }
    },
    clear(webContentsId) {
      if (webContentsId === undefined || state?.webContentsId === webContentsId) {
        state = null
      }
    },
    matches(webContentsId, options) {
      if (!state || Date.now() > state.until) {
        state = null
        return false
      }
      if (state.webContentsId !== webContentsId) {
        return false
      }
      if (options?.consume) {
        state = null
      }
      return true
    }
  }
}

/** Expiring one-shot payload scoped to one WebContents so later loads never replay stale intents. */
export function createWebContentsTimedIntent<T>(defaultDurationMs = 30_000): {
  set: (webContentsId: number, value: T, durationMs?: number) => void
  clear: (webContentsId?: number) => void
  consume: (webContentsId: number) => T | null
} {
  let state: { webContentsId: number; value: T; until: number } | null = null
  return {
    set(webContentsId, value, durationMs = defaultDurationMs) {
      state = { webContentsId, value, until: Date.now() + durationMs }
    },
    clear(webContentsId) {
      if (webContentsId === undefined || state?.webContentsId === webContentsId) {
        state = null
      }
    },
    consume(webContentsId) {
      if (!state || Date.now() > state.until) {
        state = null
        return null
      }
      if (state.webContentsId !== webContentsId) {
        return null
      }
      const { value } = state
      state = null
      return value
    }
  }
}
