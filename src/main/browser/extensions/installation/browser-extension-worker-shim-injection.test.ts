import { describe, expect, it } from 'vitest'
import {
  buildBrowserExtensionWorkerShimInjection,
  withBrowserExtensionModuleShimImport
} from './browser-extension-worker-shim-injection'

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

describe('module worker shim import', () => {
  it.each([
    { name: 'U+2028', separator: '\u2028' },
    { name: 'U+2029', separator: '\u2029' }
  ])('keeps the import outside the worker block after a $name hashbang', ({ separator }) => {
    const worker = Buffer.from(
      `#!/usr/bin/env node${separator}if (true) {\n  globalThis.workerStarted = true;\n}\n`
    )
    const injected = withBrowserExtensionModuleShimImport(worker)

    expect(injected?.toString()).toBe(
      `#!/usr/bin/env node${separator}import "/orca-extension-api.js";if (true) {\n  globalThis.workerStarted = true;\n}\n`
    )
  })
})
