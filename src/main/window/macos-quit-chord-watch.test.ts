import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HOLD_QUIT_DURATION_MS } from '../../shared/mac-hold-quit'

type NativeAddonMock = {
  install: ReturnType<typeof vi.fn>
  uninstall: ReturnType<typeof vi.fn>
  startWatch: ReturnType<typeof vi.fn>
  cancelWatch: ReturnType<typeof vi.fn>
}

const mocks = vi.hoisted(() => ({
  isPackaged: false,
  appPath: '/app',
  requireNative: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return mocks.isPackaged
    },
    getAppPath: () => mocks.appPath
  }
}))

vi.mock('node:module', () => ({
  createRequire: () => mocks.requireNative
}))

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

function makeAddon(): NativeAddonMock {
  return {
    install: vi.fn(() => true),
    uninstall: vi.fn(),
    startWatch: vi.fn(),
    cancelWatch: vi.fn()
  }
}

beforeEach(() => {
  vi.resetModules()
  mocks.isPackaged = false
  mocks.appPath = '/app'
  mocks.requireNative.mockReset()
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
})

afterEach(() => {
  if (originalPlatform) {
    Object.defineProperty(process, 'platform', originalPlatform)
  }
  vi.restoreAllMocks()
})

it('maps DOM codes to macOS keyCodes, emits watching immediately, and completes once', async () => {
  const addon = makeAddon()
  let nativeCallback: ((event: unknown) => void) | undefined
  addon.startWatch.mockImplementation((_keyCode, _durationMs, onEvent) => {
    nativeCallback = onEvent
    return { state: 'watching', id: 7 }
  })
  mocks.requireNative.mockReturnValue(addon)

  const { watchMacQuitChord } = await import('./macos-quit-chord-watch')
  const emit = vi.fn()
  const stop = watchMacQuitChord('KeyQ', emit)

  expect(mocks.requireNative).toHaveBeenCalledWith('/app/out/native/orca_hold_quit.node')
  expect(addon.install).toHaveBeenCalledOnce()
  expect(addon.startWatch).toHaveBeenCalledWith(12, HOLD_QUIT_DURATION_MS, expect.any(Function))
  expect(emit.mock.calls).toEqual([['watching']])

  nativeCallback?.('held')
  nativeCallback?.('held')
  stop()
  expect(emit.mock.calls).toEqual([['watching'], ['held']])
  expect(addon.cancelWatch).not.toHaveBeenCalled()
})

it('cancels the native watch generation and ignores subsequent native events', async () => {
  const addon = makeAddon()
  let nativeCallback: ((event: unknown) => void) | undefined
  addon.startWatch.mockImplementation((_keyCode, _durationMs, onEvent) => {
    nativeCallback = onEvent
    return { state: 'watching', id: 42 }
  })
  mocks.requireNative.mockReturnValue(addon)

  const { watchMacQuitChord } = await import('./macos-quit-chord-watch')
  const emit = vi.fn()
  const stop = watchMacQuitChord('KeyA', emit)
  expect(addon.startWatch).toHaveBeenCalledWith(0, HOLD_QUIT_DURATION_MS, expect.any(Function))

  stop()
  stop()
  nativeCallback?.('held')
  expect(addon.cancelWatch).toHaveBeenCalledExactlyOnceWith(42)
  expect(emit.mock.calls).toEqual([['watching']])
})

it('propagates synchronous released fast taps without starting a watch', async () => {
  const addon = makeAddon()
  addon.startWatch.mockReturnValue({ state: 'released' })
  mocks.requireNative.mockReturnValue(addon)

  const { watchMacQuitChord } = await import('./macos-quit-chord-watch')
  const emit = vi.fn()
  const stop = watchMacQuitChord('KeyQ', emit)
  stop()

  expect(emit.mock.calls).toEqual([['released']])
  expect(addon.cancelWatch).not.toHaveBeenCalled()
})

it('installs and uninstalls eagerly via setMacQuitChordMonitorEnabled without loading when disabled', async () => {
  const addon = makeAddon()
  mocks.requireNative.mockReturnValue(addon)

  const { setMacQuitChordMonitorEnabled } = await import('./macos-quit-chord-watch')
  setMacQuitChordMonitorEnabled(false)
  expect(mocks.requireNative).not.toHaveBeenCalled()

  setMacQuitChordMonitorEnabled(true)
  expect(addon.install).toHaveBeenCalledOnce()

  setMacQuitChordMonitorEnabled(false)
  expect(addon.uninstall).toHaveBeenCalledOnce()
})

it.each(['unknown-code', 'missing-addon', 'install-failed', 'bad-state', 'bad-callback-event'])(
  'fails closed for %s',
  async (reason) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const addon = makeAddon()
    let nativeCallback: ((event: unknown) => void) | undefined
    if (reason === 'missing-addon') {
      mocks.requireNative.mockImplementation(() => {
        throw new Error('Cannot find module')
      })
    } else {
      if (reason === 'install-failed') {
        addon.install.mockReturnValue(false)
      } else if (reason === 'bad-state') {
        addon.startWatch.mockReturnValue({ state: 'unexpected' })
      } else if (reason === 'bad-callback-event') {
        addon.startWatch.mockImplementation((_keyCode, _durationMs, onEvent) => {
          nativeCallback = onEvent
          return { state: 'watching', id: 3 }
        })
      }
      mocks.requireNative.mockReturnValue(addon)
    }

    const { watchMacQuitChord } = await import('./macos-quit-chord-watch')
    const emit = vi.fn()
    watchMacQuitChord(reason === 'unknown-code' ? 'F12' : 'KeyQ', emit)
    if (reason === 'bad-callback-event') {
      nativeCallback?.('unexpected')
      expect(emit.mock.calls).toEqual([['watching'], ['unavailable']])
    } else {
      expect(emit.mock.calls).toEqual([['unavailable']])
    }
    warn.mockRestore()
  }
)
