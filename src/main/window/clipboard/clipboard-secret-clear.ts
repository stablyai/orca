import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { clipboard } from 'electron'
import { clearClipboardIfMatches } from './clipboard-text-publisher'

// A copied secret (a webhook key) leaves the clipboard after a minute, unless something else replaced it.
export const SECRET_CLIPBOARD_CLEAR_MS = 60_000
const MAX_CLEAR_RETRIES = 2

type SecretClipboardDeps<Timer> = {
  readText: () => Promise<string>
  clearIfMatches: typeof clearClipboardIfMatches
  setTimer: (run: () => void, ms: number) => Timer
  clearTimer: (timer: Timer) => void
}

export function createSecretClipboardClearer<Timer>(
  deps: SecretClipboardDeps<Timer>
): (text: string) => void {
  let pending: Timer | null = null
  let generation = 0
  return (text) => {
    if (pending !== null) {
      deps.clearTimer(pending)
    }
    const scheduled = ++generation
    let retries = 0
    function retry() {
      if (scheduled !== generation) {
        return
      }
      if (retries++ < MAX_CLEAR_RETRIES) {
        pending = deps.setTimer(attempt, 1000)
      } else {
        console.error('[clipboard] secret clear failed')
      }
    }
    function attempt() {
      if (scheduled !== generation) {
        return
      }
      pending = null
      void deps
        .clearIfMatches(async () => {
          // A stalled external owner must not keep later copies behind this read.
          const current = await withTimeout(deps.readText(), 2000, null)
          return current === null ? null : current === text && scheduled === generation
        }, retry)
        .catch(retry)
    }
    pending = deps.setTimer(attempt, SECRET_CLIPBOARD_CLEAR_MS)
  }
}

/** Wired to the system clipboard, for clipboard:writeSecretText. */
export const clearSecretFromClipboard = createSecretClipboardClearer({
  readText: () => clipboard.readText(),
  // The same publisher wrote the secret: on Wayland only its helper owns the clipboard.
  clearIfMatches: clearClipboardIfMatches,
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (timer) => clearTimeout(timer)
})
