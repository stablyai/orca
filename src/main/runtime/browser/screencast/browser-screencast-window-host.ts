import type { BrowserScreencastOptions } from '../../../browser/cdp/screencast/browser-screencast-stream-types'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'

const HOST_SCREEN_LOCKED_MESSAGE =
  "The host's screen is locked, so this page can't draw. Reconnect once the host is unlocked."
const HOST_DISPLAY_ASLEEP_MESSAGE =
  "This page didn't draw on the host. The host's display may be asleep."

export type ScreencastWindowHostHold = {
  release: () => void
  captureOptions: Pick<
    BrowserScreencastOptions,
    'noFrameMessage' | 'readHostDeviceScaleFactor' | 'watchHostDeviceScaleFactor'
  >
}

/** A window host's pages are webviews that draw only while its window is drawn and its screen is on and unlocked. */
export function holdScreencastWindowHost(
  guest: { id: number; getType(): string },
  host: Pick<RuntimeBrowserCommandHost, 'getAvailableAuthoritativeWindowId'>,
  onScreenLocked: (message: string) => void
): ScreencastWindowHostHold {
  // Offscreen pages, including those a serve host keeps after a desktop attaches, keep their own frame clock.
  const desktop = getRuntimeDesktopSurface()
  const captureOptions = {
    readHostDeviceScaleFactor: () => desktop.browserGuestDeviceScaleFactor?.(guest.id) ?? 1,
    watchHostDeviceScaleFactor: (listener: () => void) =>
      desktop.watchBrowserGuestDeviceScaleFactor?.(guest.id, listener) ?? (() => {})
  }
  const windowId = guest.getType() === 'webview' ? host.getAvailableAuthoritativeWindowId() : null
  if (windowId === null) {
    return { release: () => {}, captureOptions }
  }
  // Hidden host compositors stop producing guest frames when throttled.
  const releasePublication = desktop.holdRendererPublication?.(windowId)
  const releaseDisplay = desktop.holdDisplayAwake?.()
  const stopLockWatch = desktop.onScreenLocked?.(() => onScreenLocked(HOST_SCREEN_LOCKED_MESSAGE))
  return {
    release: () => {
      releasePublication?.()
      releaseDisplay?.()
      stopLockWatch?.()
    },
    captureOptions: {
      ...captureOptions,
      noFrameMessage: () => {
        const state = desktop.readScreenState?.()
        return state === 'locked'
          ? HOST_SCREEN_LOCKED_MESSAGE
          : state === 'idle'
            ? HOST_DISPLAY_ASLEEP_MESSAGE
            : undefined
      }
    }
  }
}
