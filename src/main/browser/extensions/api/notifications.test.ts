import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => {
  const createdNotifications: Record<string, unknown>[] = []
  return { createdNotifications }
})

vi.mock('electron', () => {
  class FakeNotification {
    static isSupported = () => true
    constructor(options: Record<string, unknown>) {
      state.createdNotifications.push(options)
    }
    on = vi.fn()
    once = vi.fn()
    removeAllListeners = vi.fn()
  }
  return {
    Notification: FakeNotification,
    nativeImage: { createFromPath: vi.fn() }
  }
})

vi.mock('../../../window/activation/foreground-activation-policy', () => ({
  isBackgroundLaunch: () => false
}))
vi.mock('../../../notifications/desktop-notification', () => ({
  closeDesktopNotification: vi.fn(),
  showDesktopNotification: vi.fn()
}))
vi.mock('../api-runtime/browser-extension-api-host', () => ({
  emitBrowserExtensionEvent: vi.fn()
}))
vi.mock('../installation/browser-extension-manifest', () => ({
  resolveInsideExtensionDirectory: vi.fn(() => null)
}))
vi.mock('../permissions/browser-extension-user-gesture', () => ({
  noteBrowserExtensionUserGesture: vi.fn()
}))
vi.mock('../profile-sessions/browser-extension-idle-kept-state', () => ({
  noteBrowserExtensionNeedsCleanStart: vi.fn()
}))

import {
  getBrowserExtensionNamespace,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import { registerNotificationsNamespace, sanitizeNotificationOptions } from './notifications'

function createCaller(): BrowserExtensionCaller {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: notifications only reads session.extensions.on, extension.id/path, and browserProfileId.
  return {
    session: { extensions: { on: vi.fn() } },
    extension: { id: 'a'.repeat(32), path: '/tmp/ext' },
    browserProfileId: 'profile'
  } as unknown as BrowserExtensionCaller
}

beforeEach(() => {
  state.createdNotifications = []
})

describe('chrome.notifications option bounds', () => {
  it('trims buttons to the first two entries and strips extra button fields', () => {
    const first = { title: 'First', extra: 'drop-me' }
    const sanitized = sanitizeNotificationOptions({
      type: 'basic',
      title: 'Alert',
      message: 'Body',
      buttons: [first, { title: 'Second' }, { title: 'Third' }, { title: 'Fourth' }]
    })

    expect(sanitized.buttons).toEqual([{ title: 'First' }, { title: 'Second' }])
  })

  it('accepts >2 buttons on create/update without failing, strips unknown fields, and caps huge arrays', () => {
    registerNotificationsNamespace()
    const methods = getBrowserExtensionNamespace('notifications')?.methods
    const caller = createCaller()

    const id = methods?.create.invoke(caller, [
      'notif-1',
      {
        type: 'basic',
        title: 'Hello',
        message: 'World',
        unknownField: 'should-not-fail-or-persist',
        buttons: [{ title: 'One', iconUrl: 'unused.png' }, { title: 'Two' }, { title: 'Three' }]
      }
    ])
    expect(id).toBe('notif-1')

    const updated = methods?.update.invoke(caller, [
      'notif-1',
      {
        title: 'Updated',
        buttons: [{ title: 'A' }, { title: 'B' }, { title: 'C' }]
      }
    ])
    expect(updated).toBe(true)

    if (process.platform === 'darwin') {
      expect(state.createdNotifications.at(-1)?.actions).toEqual([
        { type: 'button', text: 'A' },
        { type: 'button', text: 'B' }
      ])
    }

    const tooManyButtons = Array.from({ length: 33 }, (_, i) => ({ title: `Btn ${i}` }))
    expect(() =>
      methods?.create.invoke(caller, [
        'notif-too-many',
        {
          type: 'basic',
          title: 'Spam',
          message: 'Too many buttons',
          buttons: tooManyButtons
        }
      ])
    ).toThrow()
  })
})
