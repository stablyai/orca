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

  it('keeps cached modules when a leaked global cannot be deleted', async () => {
    const mocker = createFakeMocker()
    globalThis.__vitest_mocker__ = mocker

    await runSetupFile()
    const endOfFile = registeredAfterAll.at(-1)

    const owner = makeNode({ evaluated: true, exports: { owner: true } })
    mocker.evaluatedModules.idToModuleMap.set('/app/non-configurable-owner.ts', owner)
    Object.defineProperty(globalThis, '__orcaTestNonConfigurableGlobal', {
      value: 'fixed',
      configurable: false
    })

    // Neither the defining file's afterAll nor the next file's sweep may count it as dropped.
    await endOfFile()
    expect(owner.evaluated).toBe(true)

    await runSetupFile()
    expect(globalThis.__orcaTestNonConfigurableGlobal).toBe('fixed')
    expect(owner.evaluated).toBe(true)
    expect(owner.exports).toEqual({ owner: true })
    expect(owner.importers.size).toBe(1)
  })
})
