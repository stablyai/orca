import { afterEach, describe, expect, it, vi } from 'vitest'
import { installBrowserExtensionInertApis } from './browser-extension-inert-apis'

type ManagedArea = { get: (...args: unknown[]) => Promise<Record<string, unknown>> | undefined }

function installManagedStorage(): {
  managed: ManagedArea
  runtime: { getManifest: () => Record<string, unknown>; lastError?: { message: string } }
} {
  const managed: ManagedArea = {
    get: () => Promise.reject(new Error('"managed" is not available in this instance of Chrome'))
  }
  const runtime: { getManifest: () => Record<string, unknown>; lastError?: { message: string } } = {
    getManifest: () => ({ permissions: ['storage'] })
  }
  vi.stubGlobal('chrome', {
    runtime,
    storage: { managed }
  })
  installBrowserExtensionInertApis('page')
  return { managed, runtime }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('installBrowserExtensionInertApis storage.managed', () => {
  it('answers get with the defaults an extension passes, as Chrome does without a policy', async () => {
    const { managed } = installManagedStorage()
    const defaults = { blockAds: true, allow: ['example.com'] }
    const callback = vi.fn()
    managed.get(defaults, callback)
    const policy = managed.get(defaults)
    defaults.blockAds = false
    defaults.allow.push('example.org')
    const asked = { blockAds: true, allow: ['example.com'] }
    await expect(policy).resolves.toEqual(asked)
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith(asked))
  })

  it('answers get with nothing for key names or no keys', async () => {
    const { managed } = installManagedStorage()
    await expect(managed.get('blockAds')).resolves.toEqual({})
    await expect(managed.get(['blockAds', 'mode'])).resolves.toEqual({})
    await expect(managed.get()).resolves.toEqual({})
    const callback = vi.fn()
    managed.get(callback)
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith({}))
  })

  it('returns an empty plain object for objects whose toJSON produces undefined or non-objects', async () => {
    const { managed } = installManagedStorage()
    await expect(managed.get({ toJSON: () => undefined })).resolves.toEqual({})
    await expect(managed.get(new Date(0))).resolves.toEqual({})
    await expect(managed.get({ toJSON: () => 'scalar' })).resolves.toEqual({})
    await expect(managed.get({ toJSON: () => [1, 2] })).resolves.toEqual({})
    await expect(managed.get({ toJSON: () => null })).resolves.toEqual({})

    const callback = vi.fn()
    managed.get({ toJSON: () => undefined }, callback)
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith({}))
  })

  it('rejects promises and reports runtime.lastError to callbacks on unserializable defaults without throwing synchronously', async () => {
    const { managed, runtime } = installManagedStorage()
    const circular: Record<string, unknown> = {}
    circular.self = circular

    let bigIntPromise: Promise<Record<string, unknown>> | undefined
    expect(() => {
      bigIntPromise = managed.get({ count: 1n })
    }).not.toThrow()
    await expect(bigIntPromise).rejects.toThrow()

    let circularPromise: Promise<Record<string, unknown>> | undefined
    expect(() => {
      circularPromise = managed.get(circular)
    }).not.toThrow()
    await expect(circularPromise).rejects.toThrow()

    let seenError: string | undefined
    const callback = vi.fn(() => {
      seenError = runtime.lastError?.message
    })
    expect(() => {
      managed.get({ count: 1n }, callback)
    }).not.toThrow()
    await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(1))
    expect(seenError).toBeTruthy()
    expect(runtime.lastError).toBeUndefined()
  })
})
