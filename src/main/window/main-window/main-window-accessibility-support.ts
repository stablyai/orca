import { app, ipcMain, type WebContents } from 'electron'

const IS_ENABLED_CHANNEL = 'window:isAccessibilitySupportEnabled'
const CHANGED_CHANNEL = 'window:accessibility-support-changed'
// On macOS the getter can settle seconds after the last event, whose payload can still be stale.
const SETTLE_DELAYS_MS = [0, 250, 1_000, 2_500, 5_000, 10_000, 20_000, 40_000] as const

type AccessibilityContents = Pick<WebContents, 'isDestroyed' | 'send'>

// The value each full window last received; undefined until its renderer first asks.
const published = new Map<AccessibilityContents, boolean | undefined>()
let timers: NodeJS.Timeout[] = []

const read = (): boolean => app.isAccessibilitySupportEnabled?.() ?? false

function clearTimers(): void {
  for (const timer of timers) {
    clearTimeout(timer)
  }
  timers = []
}

function publish(): void {
  const enabled = read()
  let changed = false
  for (const [contents, previous] of published) {
    if (contents.isDestroyed()) {
      continue
    }
    if (previous !== undefined && previous !== enabled) {
      contents.send(CHANGED_CHANNEL, enabled)
      changed = true
    }
    published.set(contents, enabled)
  }
  if (changed) {
    clearTimers()
  }
}

function onChanged(): void {
  clearTimers()
  timers = SETTLE_DELAYS_MS.map((delay) => setTimeout(publish, delay).unref())
}

/** Relays the app-wide accessibility flag to one full window; returns its detach. */
export function attachWindowAccessibilitySupport(contents: AccessibilityContents): () => void {
  if (published.size === 0) {
    ipcMain.handle(IS_ENABLED_CHANNEL, (event) => {
      const enabled = read()
      // A second caller reading a new value must not suppress delivery to the first.
      if (published.has(event.sender) && published.get(event.sender) === undefined) {
        published.set(event.sender, enabled)
      }
      return enabled
    })
    app.on('accessibility-support-changed', onChanged)
  }
  published.set(contents, undefined)
  return () => {
    if (published.delete(contents) && published.size === 0) {
      clearTimers()
      ipcMain.removeHandler(IS_ENABLED_CHANNEL)
      app.removeListener('accessibility-support-changed', onChanged)
    }
  }
}
