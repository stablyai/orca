import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { BrowserPageEmulation, type BrowserEmulationGuest } from './browser-page-emulation'

type SentCommand = { method: string; params: Record<string, unknown> }

function createFakeGuest(
  id: number,
  options: {
    offscreen?: boolean
    sendImpl?: (method: string, params: Record<string, unknown>) => Promise<unknown>
  } = {}
) {
  const guestEvents = new EventEmitter()
  const debuggerEvents = new EventEmitter()
  let attached = false
  let destroyed = false
  const sent: SentCommand[] = []
  let attachCount = 0
  let detachCount = 0

  const sendCommand = vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
    sent.push({ method, params })
    if (options.sendImpl) {
      return options.sendImpl(method, params)
    }
    return {}
  })

  const guest: BrowserEmulationGuest = {
    id,
    isDestroyed: () => destroyed,
    isOffscreen: () => options.offscreen === true,
    on: (event, listener) => {
      guestEvents.on(event, listener)
      return guest
    },
    once: (event, listener) => {
      guestEvents.once(event, listener)
      return guest
    },
    off: (event, listener) => {
      guestEvents.off(event, listener)
      return guest
    },
    debugger: {
      isAttached: () => attached,
      attach: vi.fn(() => {
        attached = true
        attachCount += 1
      }),
      detach: vi.fn(() => {
        attached = false
        detachCount += 1
      }),
      sendCommand,
      on: (event, listener) => {
        debuggerEvents.on(event, listener)
      },
      off: (event, listener) => {
        debuggerEvents.off(event, listener)
      }
    }
  }

  return {
    guest,
    sent,
    sendCommand,
    isAttached: () => attached,
    attachCount: () => attachCount,
    detachCount: () => detachCount,
    emitDetach: () => {
      attached = false
      debuggerEvents.emit('detach', {}, 'target closed')
    },
    destroy: () => {
      destroyed = true
      attached = false
      guestEvents.emit('destroyed')
    }
  }
}

function createController() {
  return new BrowserPageEmulation<BrowserEmulationGuest>({
    acquireDebugger: (guest) => {
      let released = false
      if (!guest.debugger.isAttached()) {
        guest.debugger.attach('1.3')
      }
      return {
        release: () => {
          if (released) {
            return
          }
          released = true
          if (!guest.isDestroyed() && guest.debugger.isAttached()) {
            guest.debugger.detach()
          }
        }
      }
    },
    sendCommand: (guest, method, params) => guest.debugger.sendCommand(method, params)
  })
}

describe('BrowserPageEmulation', () => {
  it('composes forced-colors with color-scheme and reduced-motion without clobbering siblings', async () => {
    const emulation = createController()
    const tab = createFakeGuest(101)

    await emulation.setMedia(tab.guest, { colorScheme: 'dark' }, 'page-1')
    await emulation.setMedia(tab.guest, { forcedColors: 'active' }, 'page-1')
    await emulation.setMedia(tab.guest, { reducedMotion: 'reduce' }, 'page-1')
    await emulation.setMedia(tab.guest, { forcedColors: 'none' }, 'page-1')
    const afterForcedReset = await emulation.setMedia(
      tab.guest,
      { forcedColors: 'reset' },
      'page-1'
    )
    const afterResetAll = await emulation.setMedia(tab.guest, { reset: true }, 'page-1')

    expect(afterForcedReset).toEqual({
      colorScheme: 'dark',
      reducedMotion: 'reduce',
      forcedColors: null
    })
    expect(afterResetAll).toEqual({
      colorScheme: null,
      reducedMotion: null,
      forcedColors: null,
      reset: true
    })
    expect(tab.sent).toEqual([
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }
      },
      {
        method: 'Emulation.setEmulatedMedia',
        params: {
          features: [
            { name: 'prefers-color-scheme', value: 'dark' },
            { name: 'forced-colors', value: 'active' }
          ]
        }
      },
      {
        method: 'Emulation.setEmulatedMedia',
        params: {
          features: [
            { name: 'prefers-color-scheme', value: 'dark' },
            { name: 'prefers-reduced-motion', value: 'reduce' },
            { name: 'forced-colors', value: 'active' }
          ]
        }
      },
      {
        method: 'Emulation.setEmulatedMedia',
        params: {
          features: [
            { name: 'prefers-color-scheme', value: 'dark' },
            { name: 'prefers-reduced-motion', value: 'reduce' },
            { name: 'forced-colors', value: 'none' }
          ]
        }
      },
      {
        method: 'Emulation.setEmulatedMedia',
        params: {
          features: [
            { name: 'prefers-color-scheme', value: 'dark' },
            { name: 'prefers-reduced-motion', value: 'reduce' }
          ]
        }
      },
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [] }
      }
    ])
    expect(tab.isAttached()).toBe(false)
  })

  it('preserves forced-colors and reduced-motion across site display color scheme updates and never publishes rejected writes', async () => {
    const emulation = createController()
    let pendingReject: ((error: Error) => void) | null = null
    let failNextMedia = false
    const tab = createFakeGuest(102, {
      sendImpl: async (method) => {
        if (method === 'Emulation.setEmulatedMedia' && failNextMedia) {
          failNextMedia = false
          return await new Promise((_resolve, reject) => {
            pendingReject = reject
          })
        }
        return {}
      }
    })

    emulation.applySiteColorScheme(tab.guest, 'dark')
    await emulation.setMedia(tab.guest, { forcedColors: 'active' }, 'page-1')
    emulation.applySiteColorScheme(tab.guest, 'dark')
    // Wait for the previous site-display write to settle so the failing automation write starts in flight.
    await Promise.resolve()
    await Promise.resolve()

    // Start a failing automation write, then trigger site display before it settles.
    failNextMedia = true
    const rejectedWrite = emulation.setMedia(
      tab.guest,
      { reducedMotion: 'reduce', forcedColors: 'none' },
      'page-1'
    )
    emulation.applySiteColorScheme(tab.guest, 'light')
    await vi.waitFor(() => expect(pendingReject).not.toBeNull())
    pendingReject!(new Error('CDP rejected media write'))
    await expect(rejectedWrite).rejects.toThrow('CDP rejected media write')
    // Flush the queued site-display write after the rejected automation write settles.
    await emulation.setMedia(tab.guest, { colorScheme: 'reset' }, 'page-1')

    expect(tab.sent).toEqual([
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }
      },
      {
        method: 'Emulation.setEmulatedMedia',
        params: {
          features: [
            { name: 'prefers-color-scheme', value: 'dark' },
            { name: 'forced-colors', value: 'active' }
          ]
        }
      },
      {
        method: 'Emulation.setEmulatedMedia',
        params: {
          features: [
            { name: 'prefers-color-scheme', value: 'dark' },
            { name: 'forced-colors', value: 'active' }
          ]
        }
      },
      {
        method: 'Emulation.setEmulatedMedia',
        params: {
          features: [
            { name: 'prefers-color-scheme', value: 'dark' },
            { name: 'prefers-reduced-motion', value: 'reduce' },
            { name: 'forced-colors', value: 'none' }
          ]
        }
      },
      // Site display saw only the committed forced-colors: active, never the rejected reduce/none.
      {
        method: 'Emulation.setEmulatedMedia',
        params: {
          features: [
            { name: 'prefers-color-scheme', value: 'light' },
            { name: 'forced-colors', value: 'active' }
          ]
        }
      },
      {
        method: 'Emulation.setEmulatedMedia',
        params: {
          features: [
            { name: 'prefers-color-scheme', value: 'light' },
            { name: 'forced-colors', value: 'active' }
          ]
        }
      }
    ])
  })

  it('applies and resets timezone via Emulation.setTimezoneOverride, rejects invalid IDs, and surfaces CDP errors', async () => {
    const emulation = createController()
    let rejectTimezone = false
    const tab = createFakeGuest(103, {
      sendImpl: async (method) => {
        if (method === 'Emulation.setTimezoneOverride' && rejectTimezone) {
          throw new Error('Invalid timezone id')
        }
        return {}
      }
    })

    await expect(
      emulation.setTimezone(tab.guest, { timezone: 'Mars/Olympus' }, 'page-1')
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(tab.sent).toEqual([])
    expect(tab.isAttached()).toBe(false)

    rejectTimezone = true
    await expect(
      emulation.setTimezone(tab.guest, { timezone: 'America/Los_Angeles' }, 'page-1')
    ).rejects.toThrow('Invalid timezone id')
    expect(tab.isAttached()).toBe(false)

    rejectTimezone = false
    expect(
      await emulation.setTimezone(tab.guest, { timezone: 'America/Los_Angeles' }, 'page-1')
    ).toEqual({ timezone: 'America/Los_Angeles' })
    expect(tab.isAttached()).toBe(true)

    expect(await emulation.setTimezone(tab.guest, { reset: true }, 'page-1')).toEqual({
      reset: true
    })
    expect(tab.sent.slice(-2)).toEqual([
      {
        method: 'Emulation.setTimezoneOverride',
        params: { timezoneId: 'America/Los_Angeles' }
      },
      {
        method: 'Emulation.setTimezoneOverride',
        params: { timezoneId: '' }
      }
    ])
    expect(tab.isAttached()).toBe(false)
  })

  it('persists overrides across reload/detach/offscreen guest replacement, isolates pages, and cleans up on close', async () => {
    const emulation = createController()
    const page1 = createFakeGuest(201, { offscreen: true })
    const page2 = createFakeGuest(202, { offscreen: true })

    await emulation.setMedia(page1.guest, { forcedColors: 'active' }, 'page-1')
    await emulation.setTimezone(page1.guest, { timezone: 'America/Los_Angeles' }, 'page-1')
    await emulation.setTimezone(page2.guest, { timezone: 'UTC' }, 'page-2')

    // Debugger detaches externally; next navigation commit reapplies both overrides on page-1.
    page1.emitDetach()
    await emulation.onMainFrameNavigationCommitted(page1.guest)
    expect(page1.sent.slice(-2)).toEqual([
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [{ name: 'forced-colors', value: 'active' }] }
      },
      {
        method: 'Emulation.setTimezoneOverride',
        params: { timezoneId: 'America/Los_Angeles' }
      }
    ])

    // Offscreen guest swap for page-1 reapplies active overrides to the replacement guest.
    const page1Replacement = createFakeGuest(203, { offscreen: true })
    emulation.onGuestRetired(page1.guest.id)
    await emulation.onGuestRegistered(page1Replacement.guest, 'page-1')
    expect(page1Replacement.sent).toEqual([
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [{ name: 'forced-colors', value: 'active' }] }
      },
      {
        method: 'Emulation.setTimezoneOverride',
        params: { timezoneId: 'America/Los_Angeles' }
      }
    ])

    // Closing page-1 cleans up its state and releases its debugger without affecting page-2.
    emulation.onPageClosed('page-1')
    emulation.onGuestRetired(page1Replacement.guest.id)
    expect(page1Replacement.isAttached()).toBe(false)
    expect(page2.isAttached()).toBe(true)

    // Registering a brand-new guest under reused page-1 sees no leftover overrides.
    const freshPage1 = createFakeGuest(204, { offscreen: true })
    await emulation.onGuestRegistered(freshPage1.guest, 'page-1')
    expect(freshPage1.sent).toEqual([])
  })

  it('rejects stale in-flight setMedia and setTimezone completions after guest retirement without overwriting replacement overrides', async () => {
    const emulation = createController()
    let releaseOldMedia: (() => void) | null = null
    let pauseNextOldMedia = false
    const oldGuest = createFakeGuest(301, {
      offscreen: true,
      sendImpl: async (method) => {
        if (method === 'Emulation.setEmulatedMedia' && pauseNextOldMedia) {
          pauseNextOldMedia = false
          await new Promise<void>((resolve) => {
            releaseOldMedia = resolve
          })
        }
        return {}
      }
    })

    await emulation.setMedia(oldGuest.guest, { forcedColors: 'active' }, 'page-1')
    await emulation.setTimezone(oldGuest.guest, { timezone: 'America/Los_Angeles' }, 'page-1')

    pauseNextOldMedia = true
    const staleMediaWrite = emulation.setMedia(oldGuest.guest, { forcedColors: 'none' }, 'page-1')
    await vi.waitFor(() => expect(releaseOldMedia).not.toBeNull())

    // Profile switch retires oldGuest and registers replacementGuest while oldGuest's write is still in flight.
    let releaseReplacementTimezone: (() => void) | null = null
    let pauseNextReplacementTimezone = false
    const replacementGuest = createFakeGuest(302, {
      offscreen: true,
      sendImpl: async (method) => {
        if (method === 'Emulation.setTimezoneOverride' && pauseNextReplacementTimezone) {
          pauseNextReplacementTimezone = false
          await new Promise<void>((resolve) => {
            releaseReplacementTimezone = resolve
          })
        }
        return {}
      }
    })
    emulation.onGuestRetired(oldGuest.guest.id)
    await emulation.onGuestRegistered(replacementGuest.guest, 'page-1')
    expect(replacementGuest.sent).toEqual([
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [{ name: 'forced-colors', value: 'active' }] }
      },
      {
        method: 'Emulation.setTimezoneOverride',
        params: { timezoneId: 'America/Los_Angeles' }
      }
    ])

    // Old CDP command resolves late (e.g. a second lease kept the old debugger attached).
    releaseOldMedia!()
    await expect(staleMediaWrite).rejects.toMatchObject({ code: 'browser_tab_not_found' })

    // Reapplying on replacementGuest must still see forced-colors: active, never the stale none.
    replacementGuest.emitDetach()
    await emulation.onMainFrameNavigationCommitted(replacementGuest.guest)
    expect(replacementGuest.sent.slice(-2)).toEqual([
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [{ name: 'forced-colors', value: 'active' }] }
      },
      {
        method: 'Emulation.setTimezoneOverride',
        params: { timezoneId: 'America/Los_Angeles' }
      }
    ])

    // Repeat the same stale-completion race for setTimezone.
    pauseNextReplacementTimezone = true
    const staleTimezoneWrite = emulation.setTimezone(
      replacementGuest.guest,
      { timezone: 'UTC' },
      'page-1'
    )
    await vi.waitFor(() => expect(releaseReplacementTimezone).not.toBeNull())

    const thirdGuest = createFakeGuest(303, { offscreen: true })
    emulation.onGuestRetired(replacementGuest.guest.id)
    await emulation.onGuestRegistered(thirdGuest.guest, 'page-1')

    releaseReplacementTimezone!()
    await expect(staleTimezoneWrite).rejects.toMatchObject({ code: 'browser_tab_not_found' })

    thirdGuest.emitDetach()
    await emulation.onMainFrameNavigationCommitted(thirdGuest.guest)
    expect(thirdGuest.sent.slice(-2)).toEqual([
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [{ name: 'forced-colors', value: 'active' }] }
      },
      {
        method: 'Emulation.setTimezoneOverride',
        params: { timezoneId: 'America/Los_Angeles' }
      }
    ])
  })
})
