import { afterEach, describe, expect, it, vi } from 'vitest'
import { installBrowserExtensionInertApis } from './browser-extension-inert-apis'

type ManagedArea = { get: (...args: unknown[]) => Promise<Record<string, unknown>> | undefined }

function installManagedStorage(): ManagedArea {
  const managed: ManagedArea = {
    get: () => Promise.reject(new Error('"managed" is not available in this instance of Chrome'))
  }
  vi.stubGlobal('chrome', {
    runtime: { getManifest: () => ({ permissions: ['storage'] }) },
    storage: { managed }
  })
  installBrowserExtensionInertApis('page')
  return managed
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('installBrowserExtensionInertApis storage.managed', () => {
  it('answers get with the defaults an extension passes, as Chrome does without a policy', async () => {
    const managed = installManagedStorage()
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
    const managed = installManagedStorage()
    await expect(managed.get('blockAds')).resolves.toEqual({})
    await expect(managed.get(['blockAds', 'mode'])).resolves.toEqual({})
    await expect(managed.get()).resolves.toEqual({})
    const callback = vi.fn()
    managed.get(callback)
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith({}))
  })
})
