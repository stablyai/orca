import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  attemptBrowserGuestUnload,
  installBrowserGuestUnloadPolicy,
  onBrowserGuestUnloadInterrupted
} from './browser-guest-unload-policy'

function createGuestFixture(onClose?: (opts?: Electron.CloseOpts) => void) {
  let destroyed = false
  const events = new EventEmitter()
  const close = vi.fn((opts?: Electron.CloseOpts) => {
    onClose?.(opts)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deterministic WebContents fixture for unload policy state-machine invariants.
  const guest = Object.assign(events, {
    id: 42,
    isDestroyed: () => destroyed,
    close
  }) as unknown as Electron.WebContents
  installBrowserGuestUnloadPolicy(guest)
  return {
    guest,
    events,
    close,
    markDestroyed: () => {
      events.emit('close')
      destroyed = true
      events.emit('destroyed')
    }
  }
}

function createElectronEvent() {
  let defaultPrevented = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Electron.Event for preventDefault observation.
  const event = {
    get defaultPrevented() {
      return defaultPrevented
    },
    preventDefault: () => {
      defaultPrevented = true
    }
  } as unknown as Electron.Event
  return event
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('browser-guest-unload-policy', () => {
  it('allows ordinary will-prevent-unload outside a discard probe', () => {
    const { events } = createGuestFixture()

    const event = createElectronEvent()
    events.emit('will-prevent-unload', event)

    expect(event.defaultPrevented).toBe(true)
  })

  it('keeps the guest alive and leaves event.defaultPrevented false when beforeunload prevents discard', async () => {
    const { guest, events, close } = createGuestFixture(() => {
      const event = createElectronEvent()
      events.emit('will-prevent-unload', event)
      expect(event.defaultPrevented).toBe(false)
      const native = createElectronEvent()
      events.emit('-before-unload-fired', native, false)
      expect(native.defaultPrevented).toBe(true)
    })
    const onDestroyed = vi.fn()

    const outcome = await attemptBrowserGuestUnload(guest, { onDestroyed })

    expect(outcome).toBe('prevented')
    expect(close).toHaveBeenCalledWith({ waitForBeforeUnload: true })
    expect(onDestroyed).not.toHaveBeenCalled()
    expect(events.listenerCount('will-prevent-unload')).toBe(1)
    expect(events.listenerCount('destroyed')).toBe(0)
    expect(events.listenerCount('render-process-gone')).toBe(1)
    expect(events.listenerCount('did-start-navigation')).toBe(0)

    // Subsequent ordinary navigation unload is allowed again.
    const nextEvent = createElectronEvent()
    events.emit('will-prevent-unload', nextEvent)
    expect(nextEvent.defaultPrevented).toBe(true)
  })

  it('runs onDestroyed before existing destroyed listeners when unload succeeds', async () => {
    const order: string[] = []
    const fixture = createGuestFixture(() => {
      fixture.markDestroyed()
    })
    fixture.guest.once('destroyed', () => order.push('existing-destroyed'))

    const outcome = await attemptBrowserGuestUnload(fixture.guest, {
      onDestroyed: () => order.push('onDestroyed')
    })

    expect(outcome).toBe('destroyed')
    expect(order).toEqual(['onDestroyed', 'existing-destroyed'])
  })

  it('commits destruction when an abort arrives after close became irreversible', async () => {
    const fixture = createGuestFixture(() => fixture.events.emit('close'))
    const controller = new AbortController()
    const committed = vi.fn()
    const pending = attemptBrowserGuestUnload(fixture.guest, {
      signal: controller.signal,
      onDestroyed: committed
    })

    controller.abort()
    fixture.markDestroyed()

    expect(await pending).toBe('destroyed')
    expect(committed).toHaveBeenCalledTimes(1)
  })

  it('rechecks admission after a clean native reply before closing the guest', async () => {
    const { guest, events, close } = createGuestFixture()
    let hidden = true
    const done = attemptBrowserGuestUnload(guest, { canClose: () => hidden })
    const native = createElectronEvent()
    events.emit('-before-unload-fired', native, true)
    hidden = false

    expect(native.defaultPrevented).toBe(true)
    expect(await done).toBe('aborted')
    expect(close.mock.calls).toEqual([[{ waitForBeforeUnload: true }]])
  })

  it('retains a slow guest when Chromium supplies a synthetic proceed result', async () => {
    const { guest, events, close } = createGuestFixture()
    const now = vi.spyOn(performance, 'now').mockReturnValue(100)
    const done = attemptBrowserGuestUnload(guest)
    now.mockReturnValue(601)
    const reply = createElectronEvent()
    events.emit('-before-unload-fired', reply, true)
    await Promise.resolve()

    expect(reply.defaultPrevented).toBe(true)
    expect(close.mock.calls).toEqual([[{ waitForBeforeUnload: true }]])
    expect(await done).toBe('timed-out')
  })

  it.each([
    { sequence: ['unresponsive'], proceed: false },
    { sequence: ['will-prevent-unload', 'unresponsive'], proceed: true },
    { sequence: ['unresponsive', 'will-prevent-unload'], proceed: true }
  ])('honors an explicit unload refusal across $sequence', async ({ sequence, proceed }) => {
    const closing = Promise.withResolvers<void>()
    const { guest, events } = createGuestFixture(() => closing.resolve())
    let retry = false
    const unload = attemptBrowserGuestUnload(guest, {
      prepare: (signal) => {
        onBrowserGuestUnloadInterrupted(signal, () => {
          retry = true
        })
        return Promise.resolve(true)
      }
    })
    await closing.promise
    for (const type of sequence) {
      const event = createElectronEvent()
      events.emit(type, event)
      expect(event.defaultPrevented).toBe(false)
    }
    const reply = createElectronEvent()
    events.emit('-before-unload-fired', reply, proceed)
    expect(reply.defaultPrevented).toBe(true)
    expect(await unload).toBe('aborted')
    expect(retry).toBe(false)
  })

  it('settles as timed-out on a missed event and restores normal unload policy with no listener leaks', async () => {
    vi.useFakeTimers()
    const { guest, events } = createGuestFixture()
    const onDestroyed = vi.fn()

    const pending = attemptBrowserGuestUnload(guest, { onDestroyed, timeoutMs: 250 })
    vi.advanceTimersByTime(250)
    const outcome = await pending

    expect(outcome).toBe('timed-out')
    expect(onDestroyed).not.toHaveBeenCalled()
    expect(events.listenerCount('will-prevent-unload')).toBe(1)
    expect(events.listenerCount('destroyed')).toBe(0)
    expect(events.listenerCount('render-process-gone')).toBe(1)
    expect(events.listenerCount('did-start-navigation')).toBe(0)

    const laterEvent = createElectronEvent()
    events.emit('will-prevent-unload', laterEvent)
    expect(laterEvent.defaultPrevented).toBe(true)
    const lateNative = createElectronEvent()
    events.emit('-before-unload-fired', lateNative, true)
    expect(lateNative.defaultPrevented).toBe(true)
  })

  it('aborts cleanly if the renderer dies mid-step, starts navigating, or is externally aborted', async () => {
    // 1. Renderer dies mid-step
    const crashed = createGuestFixture()
    const onDestroyedCrash = vi.fn()
    const crashPending = attemptBrowserGuestUnload(crashed.guest, { onDestroyed: onDestroyedCrash })
    crashed.events.emit('render-process-gone')
    expect(await crashPending).toBe('aborted')
    expect(onDestroyedCrash).not.toHaveBeenCalled()
    crashed.close.mockImplementation(crashed.markDestroyed)
    expect(await attemptBrowserGuestUnload(crashed.guest)).toBe('destroyed')

    // 2. Main-frame navigation starts mid-probe
    const navigating = createGuestFixture()
    const navPending = attemptBrowserGuestUnload(navigating.guest)
    navigating.events.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(await navPending).toBe('aborted')
    navigating.events.emit('did-navigate')
    navigating.close.mockImplementation(navigating.markDestroyed)
    expect(await attemptBrowserGuestUnload(navigating.guest)).toBe('destroyed')

    // 3. External abort (e.g. explicit close or shutdown)
    const aborted = createGuestFixture()
    const controller = new AbortController()
    const abortPending = attemptBrowserGuestUnload(aborted.guest, { signal: controller.signal })
    controller.abort()
    expect(await abortPending).toBe('aborted')
    const lateReply = createElectronEvent()
    aborted.events.emit('-before-unload-fired', lateReply, true)
    expect(lateReply.defaultPrevented).toBe(true)
  })
})
