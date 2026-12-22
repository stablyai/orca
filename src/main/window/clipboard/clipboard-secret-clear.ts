import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { clipboard } from 'electron'
import { clearClipboardIfMatches } from './clipboard-text-publisher'

// A copied secret (a webhook key) leaves the clipboard after a minute, unless something else replaced it.
export const SECRET_CLIPBOARD_CLEAR_MS = 60_000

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
    pending = deps.setTimer(() => {
      pending = null
      void deps
        .clearIfMatches(async () => {
          // A stalled external owner must not keep later copies behind this read.
          const current = await withTimeout(deps.readText(), 2000, null)
          return current === text && scheduled === generation
        })
        .catch(() => {
          console.error('[clipboard] secret clear failed')
        })
    }, SECRET_CLIPBOARD_CLEAR_MS)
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
