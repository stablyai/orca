import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as BrowserLocationAccessModule from './browser-location-access'

const { requireAddon } = vi.hoisted(() => ({
  requireAddon: vi.fn<() => unknown>()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => '/fake-app'
  }
}))

vi.mock('node:module', () => ({
  createRequire: () => requireAddon
}))

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

async function loadModule(): Promise<typeof BrowserLocationAccessModule> {
  vi.resetModules()
  return import('./browser-location-access')
}

afterEach(() => {
  requireAddon.mockReset()
  if (originalPlatform) {
    Object.defineProperty(process, 'platform', originalPlatform)
  }
})

describe('browser-location-access', () => {
  it('returns true immediately without prompting when macOS status is already granted', async () => {
    setPlatform('darwin')
    const requestWhenInUseAuthorization = vi.fn(() => true)
    requireAddon.mockReturnValue({
      getAuthorizationStatus: () => 'granted',
      requestWhenInUseAuthorization
    })

    const { hasSystemLocationAccess, requestSystemLocationAccess } = await loadModule()
    expect(hasSystemLocationAccess()).toBe(true)
    await expect(requestSystemLocationAccess()).resolves.toBe(true)
    expect(requestWhenInUseAuthorization).not.toHaveBeenCalled()
  })

  it.each(['denied', 'restricted', 'disabled'] as const)(
    'denies access immediately without prompting when macOS status is %s',
    async (status) => {
      setPlatform('darwin')
      const requestWhenInUseAuthorization = vi.fn(() => true)
      requireAddon.mockReturnValue({
        getAuthorizationStatus: () => status,
        requestWhenInUseAuthorization
      })

      const { hasSystemLocationAccess, requestSystemLocationAccess } = await loadModule()
      expect(hasSystemLocationAccess()).toBe(false)
      await expect(requestSystemLocationAccess()).resolves.toBe(false)
      expect(requestWhenInUseAuthorization).not.toHaveBeenCalled()
    }
  )

  it('deduplicates concurrent macOS prompts onto one single-flight request', async () => {
    setPlatform('darwin')
    let status = 'not-determined'
    const pendingCallbacks: ((nextStatus: unknown) => void)[] = []
    const requestWhenInUseAuthorization = vi.fn((cb: (nextStatus: unknown) => void) => {
      pendingCallbacks.push(cb)
      return true
    })
    requireAddon.mockReturnValue({
      getAuthorizationStatus: () => status,
      requestWhenInUseAuthorization
    })

    const { hasSystemLocationAccess, requestSystemLocationAccess } = await loadModule()
    expect(hasSystemLocationAccess()).toBe(false)

    const first = requestSystemLocationAccess()
    const second = requestSystemLocationAccess()
    const third = requestSystemLocationAccess()
    expect(requestWhenInUseAuthorization).toHaveBeenCalledTimes(1)

    status = 'granted'
    const finishPrompt = pendingCallbacks.shift()
    if (!finishPrompt) {
      throw new Error('Expected native prompt callback')
    }
    finishPrompt('granted')
    await expect(Promise.all([first, second, third])).resolves.toEqual([true, true, true])
    expect(hasSystemLocationAccess()).toBe(true)
  })

  it('fails fast and clears single-flight state when native prompt cannot start', async () => {
    setPlatform('darwin')
    let allowPrompt = false
    const requestWhenInUseAuthorization = vi.fn((cb: (nextStatus: unknown) => void) => {
      if (!allowPrompt) {
        return false
      }
      cb('granted')
      return true
    })
    requireAddon.mockReturnValue({
      getAuthorizationStatus: () => 'not-determined',
      requestWhenInUseAuthorization
    })

    const { requestSystemLocationAccess } = await loadModule()
    await expect(requestSystemLocationAccess()).resolves.toBe(false)

    allowPrompt = true
    await expect(requestSystemLocationAccess()).resolves.toBe(true)
    expect(requestWhenInUseAuthorization).toHaveBeenCalledTimes(2)
  })

  it('fails closed on unexpected native status values', async () => {
    setPlatform('darwin')
    requireAddon.mockReturnValue({
      getAuthorizationStatus: () => 'unexpected',
      requestWhenInUseAuthorization: () => true
    })

    const { hasSystemLocationAccess, requestSystemLocationAccess } = await loadModule()
    expect(hasSystemLocationAccess()).toBe(false)
    await expect(requestSystemLocationAccess()).resolves.toBe(false)
  })

  it.each(['linux', 'win32'] as const)(
    'passes through on %s without loading the macOS native addon',
    async (platform) => {
      setPlatform(platform)
      const { hasSystemLocationAccess, requestSystemLocationAccess } = await loadModule()
      expect(hasSystemLocationAccess()).toBe(true)
      await expect(requestSystemLocationAccess()).resolves.toBe(true)
      expect(requireAddon).not.toHaveBeenCalled()
    }
  )

  it('falls back gracefully on macOS when the native addon cannot be loaded', async () => {
    setPlatform('darwin')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      requireAddon.mockImplementation(() => {
        throw new Error('MODULE_NOT_FOUND')
      })

      const { hasSystemLocationAccess, requestSystemLocationAccess } = await loadModule()
      expect(hasSystemLocationAccess()).toBe(true)
      await expect(requestSystemLocationAccess()).resolves.toBe(true)
      expect(requireAddon).toHaveBeenCalledTimes(1)
    } finally {
      warnSpy.mockRestore()
    }
  })
})
