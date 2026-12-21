import { expect, it, vi } from 'vitest'
import type { DesktopNotificationSound } from '../runtime/construction/runtime-desktop-surface'
import type { NotificationAuthorizationStatus } from '../ipc/notifications/notification-authorization-status'

const { focusedFullWindow } = vi.hoisted(() => ({
  focusedFullWindow: vi.fn()
}))
vi.mock('../window/app-window-registry', () => ({ focusedFullWindow }))

const { resolveChosenNotificationSound } = await import('./electron-notification-chosen-sound')

type Authorization = NotificationAuthorizationStatus | null | 'unreadable'
type Window = 'ready' | 'loading' | 'crashed' | 'none'

const bong: DesktopNotificationSound = { id: 'bong', volume: 40 }
const system: DesktopNotificationSound = { id: 'system', volume: 100 }
const none: DesktopNotificationSound = { id: 'none', volume: 100 }

function rendererFor(window: Window) {
  if (window === 'none') {
    return null
  }
  return {
    send: () => {},
    isLoading: () => window === 'loading',
    isCrashed: () => window === 'crashed'
  }
}

// `none` mutes everywhere; otherwise only an authorized macOS banner with a live window is muted for
// the window to play the sound, so the owner never gets a silent banner by accident.
it.each<
  [DesktopNotificationSound | undefined, NodeJS.Platform, Authorization, Window, boolean, boolean]
>([
  [bong, 'darwin', 'authorized', 'ready', true, true],
  [bong, 'darwin', 'denied', 'ready', false, false],
  [bong, 'darwin', 'not-determined', 'ready', false, false],
  [bong, 'darwin', 'unknown', 'ready', false, false],
  [bong, 'darwin', null, 'ready', false, false],
  [bong, 'darwin', 'unreadable', 'ready', false, false],
  [bong, 'darwin', 'authorized', 'none', false, false],
  [bong, 'darwin', 'authorized', 'loading', false, false],
  [bong, 'darwin', 'authorized', 'crashed', false, false],
  [bong, 'win32', 'authorized', 'ready', false, false],
  [bong, 'linux', 'authorized', 'ready', false, false],
  [system, 'darwin', 'authorized', 'ready', false, false],
  [undefined, 'darwin', 'authorized', 'ready', false, false],
  [none, 'darwin', 'authorized', 'ready', true, false],
  [none, 'win32', 'authorized', 'ready', true, false],
  [none, 'linux', 'authorized', 'ready', true, false]
])(
  '%o on %s, authorization %s, window %s -> silent %s, plays %s',
  async (sound, platform, authorization, window, silent, plays) => {
    const webContents = rendererFor(window)
    focusedFullWindow.mockReturnValue(webContents ? { window: { webContents } } : null)
    const readAuthorization = () =>
      authorization === 'unreadable'
        ? Promise.reject(new Error('helper failed'))
        : Promise.resolve(authorization)

    const result = await resolveChosenNotificationSound(sound, platform, readAuthorization)

    expect({ silent: result.silent, plays: result.play !== undefined }).toEqual({ silent, plays })
  }
)
