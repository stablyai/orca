import { afterEach, describe, expect, it, vi } from 'vitest'
import { KEYBOARD_LAYOUT_CHANGED_CHANNEL } from '../../../shared/keybindings/keyboard-layout-events'

const originalPlatform = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

async function setupNotifications(platform: NodeJS.Platform) {
  vi.resetModules()
  setPlatform(platform)
  const sent: { channel: string; event: unknown }[] = []
  let callback: (() => void) | null = null
  const subscribeNotification = vi.fn((_name: string, fn: () => void) => {
    callback = fn
    return 42
  })
  const unsubscribeNotification = vi.fn()
  const once = vi.fn()
  const removeListener = vi.fn()

  vi.doMock('electron', () => ({
    app: { once, removeListener },
    BrowserWindow: {
      getAllWindows: () => [
        {
          isDestroyed: () => false,
          webContents: {
            isDestroyed: () => false,
            send: (channel: string, event: unknown) => sent.push({ channel, event })
          }
        }
      ]
    },
    systemPreferences: { subscribeNotification, unsubscribeNotification }
  }))

  const mod = await import('./macos-keyboard-layout-change-notifications')
  return {
    register: mod.registerMacKeyboardLayoutChangeNotifications,
    trigger: () => callback?.(),
    sent,
    subscribeNotification,
    unsubscribeNotification
  }
}

afterEach(() => {
  setPlatform(originalPlatform)
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('registerMacKeyboardLayoutChangeNotifications', () => {
  it('coalesces rapid bursts into a single latest-generation refresh event', async () => {
    const harness = await setupNotifications('darwin')
    const dispose = harness.register()

    harness.trigger()
    harness.trigger()
    harness.trigger()

    expect(harness.sent).toEqual([
      { channel: KEYBOARD_LAYOUT_CHANGED_CHANNEL, event: { phase: 'invalidated', generation: 1 } },
      { channel: KEYBOARD_LAYOUT_CHANGED_CHANNEL, event: { phase: 'invalidated', generation: 2 } },
      { channel: KEYBOARD_LAYOUT_CHANGED_CHANNEL, event: { phase: 'invalidated', generation: 3 } }
    ])

    await Promise.resolve()

    expect(harness.sent).toEqual([
      { channel: KEYBOARD_LAYOUT_CHANGED_CHANNEL, event: { phase: 'invalidated', generation: 1 } },
      { channel: KEYBOARD_LAYOUT_CHANGED_CHANNEL, event: { phase: 'invalidated', generation: 2 } },
      { channel: KEYBOARD_LAYOUT_CHANGED_CHANNEL, event: { phase: 'invalidated', generation: 3 } },
      { channel: KEYBOARD_LAYOUT_CHANGED_CHANNEL, event: { phase: 'refresh', generation: 3 } }
    ])

    dispose()
    expect(harness.unsubscribeNotification).toHaveBeenCalledWith(42)
  })

  it('suppresses pending refresh events once disposed', async () => {
    const harness = await setupNotifications('darwin')
    const dispose = harness.register()

    harness.trigger()
    dispose()
    await Promise.resolve()

    expect(harness.sent).toEqual([
      { channel: KEYBOARD_LAYOUT_CHANGED_CHANNEL, event: { phase: 'invalidated', generation: 1 } }
    ])
  })

  it('does not subscribe off darwin', async () => {
    const harness = await setupNotifications('linux')
    const dispose = harness.register()
    dispose()
    expect(harness.subscribeNotification).not.toHaveBeenCalled()
  })
})
