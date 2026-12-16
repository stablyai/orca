import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({
  setIsFullScreen: vi.fn()
}))

vi.mock('../../../store/index', () => ({
  useAppStore: {
    getState: () => store
  }
}))

vi.mock('@/components/browser-pane/assemble-chrome/feedback/browser-passkey-request-state', () => ({
  registerBrowserPasskeyRequestIpcBridge: vi.fn()
}))

vi.mock(
  '@/components/browser-pane/assemble-chrome/feedback/browser-sign-in-import-offer-state',
  () => ({
    registerBrowserSignInImportOfferIpcBridge: vi.fn()
  })
)

vi.mock('@/components/browser-pane/navigate/use-browser-load-stall-status', () => ({
  listenForBrowserLoadStalls: () => () => {}
}))

vi.mock('@/components/browser-pane/assemble-chrome/viewport/browser-viewport-preset-apply', () => ({
  mirrorBrowserAgentViewports: () => () => {}
}))

import { registerBrowserStateIpcBridge } from './browser-state-ipc-bridge'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('registerBrowserStateIpcBridge fullscreen seeding', () => {
  let emitFullscreenChanged: ((isFullScreen: boolean) => void) | null = null
  let isFullScreenDeferred = deferred<boolean>()
  let unsubs: (() => void)[] = []

  beforeEach(() => {
    store.setIsFullScreen.mockReset()
    emitFullscreenChanged = null
    isFullScreenDeferred = deferred<boolean>()
    unsubs = []

    const noop = () => () => {}
    vi.stubGlobal('window', {
      api: {
        ui: {
          isFullScreen: () => isFullScreenDeferred.promise,
          onFullscreenChanged: (callback: (isFullScreen: boolean) => void) => {
            emitFullscreenChanged = callback
            return () => {
              if (emitFullscreenChanged === callback) {
                emitFullscreenChanged = null
              }
            }
          }
        },
        browser: {
          onGuestLoadFailed: noop,
          onNavigationUpdate: noop,
          onActivateView: noop,
          onPaneFocus: noop,
          onOpenLinkInOrcaTab: noop,
          onSessionProfilesChanged: noop
        }
      }
    })
  })

  afterEach(() => {
    for (const unsub of unsubs) {
      unsub()
    }
    vi.unstubAllGlobals()
  })

  it('seeds isFullScreen from main when no live event arrives first', async () => {
    registerBrowserStateIpcBridge(unsubs, () => false)

    isFullScreenDeferred.resolve(true)
    await isFullScreenDeferred.promise

    expect(store.setIsFullScreen).toHaveBeenCalledTimes(1)
    expect(store.setIsFullScreen).toHaveBeenCalledWith(true)
  })

  it('lets a live fullscreen transition win over a late initial query', async () => {
    registerBrowserStateIpcBridge(unsubs, () => false)

    emitFullscreenChanged?.(false)
    isFullScreenDeferred.resolve(true)
    await isFullScreenDeferred.promise

    expect(store.setIsFullScreen).toHaveBeenCalledTimes(1)
    expect(store.setIsFullScreen).toHaveBeenCalledWith(false)
  })

  it('does not publish the initial query after unsubscribing', async () => {
    registerBrowserStateIpcBridge(unsubs, () => false)

    for (const unsub of unsubs.splice(0)) {
      unsub()
    }
    isFullScreenDeferred.resolve(true)
    await isFullScreenDeferred.promise

    expect(store.setIsFullScreen).not.toHaveBeenCalled()
  })
})
