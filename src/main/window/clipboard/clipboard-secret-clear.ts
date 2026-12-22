import { clipboard } from 'electron'
import { clearClipboardTextIf, clipboardPublication } from './clipboard-text-publisher'

// A copied secret (a webhook key) leaves the clipboard after a minute, unless something else replaced it.
export const SECRET_CLIPBOARD_CLEAR_MS = 60_000

type SecretClipboardDeps<Timer> = {
  publication: () => number
  readText: () => Promise<string>
  clear: (guard: () => Promise<boolean>) => Promise<void>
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
    const publication = deps.publication()
    const current = () => scheduled === generation && publication === deps.publication()
    function attempt(retries: number): void {
      if (!current()) {
        return
      }
      pending = null
      void deps
        .clear(async () => (await deps.readText()) === text && current())
        .catch(() => {
          if (!current()) {
            return
          }
          if (retries > 0) {
            pending = deps.setTimer(() => attempt(retries - 1), 1000)
          } else {
            console.error('[clipboard] secret clear failed after three attempts')
          }
        })
    }
    pending = deps.setTimer(() => attempt(2), SECRET_CLIPBOARD_CLEAR_MS)
  }
}

/** Wired to the system clipboard, for clipboard:writeSecretText. */
export const clearSecretFromClipboard = createSecretClipboardClearer({
  readText: () => clipboard.readText(),
  publication: clipboardPublication,
  clear: clearClipboardTextIf,
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (timer) => clearTimeout(timer)
})
