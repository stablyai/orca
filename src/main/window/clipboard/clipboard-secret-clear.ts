import { clipboard } from 'electron'
import { publishClipboardText } from './clipboard-text-publisher'

// A copied secret (a webhook key) leaves the clipboard after a minute, unless something else replaced it.
export const SECRET_CLIPBOARD_CLEAR_MS = 60_000
const CLEAR_RETRY_MS = 1_000
const CLEAR_ATTEMPTS = 5

type SecretClipboardDeps<Timer> = {
  readText: () => Promise<string>
  /** `stillSecret` runs in the clipboard queue right before the clear; false keeps the clipboard. */
  clear: (stillSecret: () => Promise<boolean>) => Promise<void>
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
    // Rechecked in the queue: a write queued ahead of the clear may have replaced the secret.
    const stillSecret = (): Promise<boolean> =>
      deps.readText().then((current) => current === text && scheduled === generation)
    const clear = (attemptsLeft: number): void => {
      pending = null
      void stillSecret()
        .then((current) => (current ? deps.clear(stillSecret) : undefined))
        .catch((error: unknown) => {
          // A full clipboard queue refuses the clear; retry while this secret is still the latest.
          if (attemptsLeft > 1 && scheduled === generation) {
            pending = deps.setTimer(() => clear(attemptsLeft - 1), CLEAR_RETRY_MS)
            return
          }
          console.error('[clipboard] secret clear failed', error)
        })
    }
    pending = deps.setTimer(() => clear(CLEAR_ATTEMPTS), SECRET_CLIPBOARD_CLEAR_MS)
  }
}

/** Wired to the system clipboard, for clipboard:writeSecretText. */
export const clearSecretFromClipboard = createSecretClipboardClearer({
  readText: () => clipboard.readText(),
  // The same publisher wrote the secret: on Wayland only its helper owns the clipboard.
  clear: (stillSecret) => publishClipboardText('', 'ordinary', stillSecret),
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (timer) => clearTimeout(timer)
})
