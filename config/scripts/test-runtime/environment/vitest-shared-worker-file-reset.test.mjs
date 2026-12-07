// @orca-isolated-worker
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const MODULE_PATH = './vitest-shared-worker-file-reset.mjs'

function makeNode({ evaluated = true, promise = Promise.resolve(), exports = { ok: true } } = {}) {
  return {
    evaluated,
    promise,
    exports,
    importers: new Set(['/app/importer.ts'])
  }
}

function createFakeMocker(entries = []) {
  const idToModuleMap = new Map(entries)
  return {
    mockPath: vi.fn(),
    reset: vi.fn(),
    registries: new Map(),
    evaluatedModules: {
      idToModuleMap,
      getModuleById: (id) => idToModuleMap.get(id)
    }
  }
}

describe('vitest-shared-worker-file-reset', () => {
  let originalMockerDescriptor
  let originalTimers
  let registeredAfterAll
  let importCounter = 0

  beforeEach(() => {
    originalMockerDescriptor = Object.getOwnPropertyDescriptor(globalThis, '__vitest_mocker__')
    originalTimers = {
      setTimeout: globalThis.setTimeout,
      setInterval: globalThis.setInterval,
      clearTimeout: globalThis.clearTimeout,
      clearInterval: globalThis.clearInterval
    }
    registeredAfterAll = []

    vi.doMock('vitest', () => ({
      afterAll: (fn) => {
        registeredAfterAll.push(fn)
      },
      vi: {
        dynamicImportSettled: vi.fn(async () => {}),
        restoreAllMocks: vi.fn(),
        useRealTimers: vi.fn(),
        unstubAllEnvs: vi.fn(),
        unstubAllGlobals: vi.fn()
      }
    }))
  })

  afterEach(() => {
    if (originalMockerDescriptor) {
      Object.defineProperty(globalThis, '__vitest_mocker__', originalMockerDescriptor)
    } else {
      delete globalThis.__vitest_mocker__
    }
    vi.doUnmock('vitest')
    globalThis.setTimeout = originalTimers.setTimeout
    globalThis.setInterval = originalTimers.setInterval
    globalThis.clearTimeout = originalTimers.clearTimeout
    globalThis.clearInterval = originalTimers.clearInterval
    delete globalThis.__orcaTestLateGlobal
    delete globalThis.__orcaTestInFileGlobal
  })

  async function runSetupFile() {
    importCounter += 1
    await import(`${MODULE_PATH}?run=${importCounter}`)
  }

  it('invalidates evaluated modules when dropping a late global between files', async () => {
    const setupModule = makeNode({ evaluated: true, exports: { readiness: true } })
    const mocker = createFakeMocker([['/app/orcad-readiness.ts', setupModule]])
    globalThis.__vitest_mocker__ = mocker

    // First file initializes per-worker state and records baseline globalKeys and setupModuleIds.
    await runSetupFile()

    const cachedModule = makeNode({ evaluated: true, exports: { polyfill: true } })
    const inFlightModule = makeNode({
      evaluated: false,
      promise: Promise.resolve('pending'),
      exports: { loading: true }
    })
    const vitestInternal = makeNode({ evaluated: true, exports: { internal: true } })

    mocker.evaluatedModules.idToModuleMap.set('/app/late-polyfill.ts', cachedModule)
    mocker.evaluatedModules.idToModuleMap.set(
      '/app/vitest-shared-worker-file-reset.mjs',
      inFlightModule
    )
    mocker.evaluatedModules.idToModuleMap.set('/node_modules/vitest/dist/chunk.js', vitestInternal)

    // Simulate a late import installing a configurable global between files.
    globalThis.__orcaTestLateGlobal = 'leaked'

    // Next file's setup should drop the global and invalidate evaluated app modules.
    await runSetupFile()

    expect('__orcaTestLateGlobal' in globalThis).toBe(false)
    expect(cachedModule.evaluated).toBe(false)
    expect(cachedModule.promise).toBeUndefined()
    expect(cachedModule.exports).toBeUndefined()
    expect(cachedModule.importers.size).toBe(0)

    // Earlier setup-file modules, in-flight setup module, and vitest internals must remain intact.
    expect(setupModule.evaluated).toBe(true)
    expect(setupModule.exports).toEqual({ readiness: true })
    expect(inFlightModule.evaluated).toBe(false)
    expect(inFlightModule.promise).toBeDefined()
    expect(inFlightModule.exports).toEqual({ loading: true })
    expect(vitestInternal.evaluated).toBe(true)
    expect(vitestInternal.exports).toEqual({ internal: true })
  })

  it('ignores non-configurable globals that cannot be deleted instead of invalidating modules', async () => {
    const mocker = createFakeMocker()
    globalThis.__vitest_mocker__ = mocker

    await runSetupFile()

    const nonConfigurableKey = `__orcaTestNonConfigurable_${Date.now()}`
    Object.defineProperty(globalThis, nonConfigurableKey, {
      value: 42,
      configurable: false,
      writable: false,
      enumerable: false
    })

    const cachedModule = makeNode({ evaluated: true, exports: { intact: true } })
    mocker.evaluatedModules.idToModuleMap.set('/app/cached.ts', cachedModule)

    // Next file's setup attempts to drop the non-configurable global, gets false, and keeps cache intact.
    await runSetupFile()

    expect(globalThis[nonConfigurableKey]).toBe(42)
    expect(cachedModule.evaluated).toBe(true)
    expect(cachedModule.exports).toEqual({ intact: true })
    expect(cachedModule.importers.size).toBe(1)
  })

  it('only resets newly evaluated modules in afterAll when a leaked global was actually deleted', async () => {
    const mocker = createFakeMocker()
    globalThis.__vitest_mocker__ = mocker

    await runSetupFile()
    const firstAfterAll = registeredAfterAll.at(-1)

    const nonConfigurableKey = `__orcaTestNonConfigurableAfterAll_${Date.now()}`
    const keptModule = makeNode({ evaluated: true, exports: { kept: true } })
    mocker.evaluatedModules.idToModuleMap.set('/app/non-configurable-owner.ts', keptModule)
    Object.defineProperty(globalThis, nonConfigurableKey, {
      value: 'fixed',
      configurable: false,
      writable: false,
      enumerable: false
    })

    await firstAfterAll()
    expect(globalThis[nonConfigurableKey]).toBe('fixed')
    expect(keptModule.evaluated).toBe(true)

    // Next file leaks a configurable global; afterAll deletes it and resets newly evaluated modules.
    await runSetupFile()
    const secondAfterAll = registeredAfterAll.at(-1)

    const leakedModule = makeNode({ evaluated: true, exports: { leaked: true } })
    mocker.evaluatedModules.idToModuleMap.set('/app/configurable-owner.ts', leakedModule)
    globalThis.__orcaTestInFileGlobal = 'temp'

    await secondAfterAll()
    expect('__orcaTestInFileGlobal' in globalThis).toBe(false)
    expect(leakedModule.evaluated).toBe(false)
    expect(leakedModule.exports).toBeUndefined()
  })
})
