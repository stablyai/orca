import { describe, expect, it } from 'vitest'
import { buildBrowserExtensionWorkerShimInjection } from './browser-extension-worker-shim-injection'

describe('background worker path', () => {
  const manifestWithWorker = (path: string) => ({
    manifest_version: 3,
    background: { service_worker: path }
  })

  it('accepts a child folder whose name starts with two dots', () => {
    expect(
      buildBrowserExtensionWorkerShimInjection(manifestWithWorker('..bg/sw.js'))?.workerPath
    ).toBe('..bg/sw.js')
  })

  it('refuses a worker outside the extension folder', () => {
    expect(() => buildBrowserExtensionWorkerShimInjection(manifestWithWorker('../sw.js'))).toThrow(
      'must be inside the extension folder'
    )
  })
})
