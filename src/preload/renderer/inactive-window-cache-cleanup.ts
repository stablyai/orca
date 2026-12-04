import { ipcRenderer, webFrame } from 'electron'

const WINDOW_ACTIVE_CHANGED_CHANNEL = 'window:active-changed'
const INACTIVE_CACHE_CLEAR_DELAY_MS = 60_000

/** Flushes Blink's decoded image/font cache after the window has stayed inactive. */
export function installInactiveWindowCacheCleanup(): void {
  let timer: ReturnType<typeof setTimeout> | null = null

  const cancel = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const onActiveChanged = (_event: unknown, active: boolean): void => {
    cancel()
    if (!active) {
      timer = setTimeout(() => {
        timer = null
        webFrame.clearCache()
      }, INACTIVE_CACHE_CLEAR_DELAY_MS)
    }
  }

  ipcRenderer.on(WINDOW_ACTIVE_CHANGED_CHANNEL, onActiveChanged)
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener(
      'beforeunload',
      () => {
        cancel()
        ipcRenderer.removeListener(WINDOW_ACTIVE_CHANGED_CHANNEL, onActiveChanged)
      },
      { once: true }
    )
  }
}
