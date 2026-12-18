import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LazyRuntimeRepositorySparsePresets } from './lazy-runtime-host-controllers'
import type * as SparsePresetsModule from '../repositories/runtime-repository-sparse-presets'

const loaderState = vi.hoisted(() => ({ failNextConstruct: false, constructed: 0 }))

vi.mock('../repositories/runtime-repository-sparse-presets', async (importOriginal) => {
  const actual = await importOriginal<typeof SparsePresetsModule>()
  class FailingOnceSparsePresets extends actual.RuntimeRepositorySparsePresets {
    constructor(
      deps: ConstructorParameters<typeof SparsePresetsModule.RuntimeRepositorySparsePresets>[0]
    ) {
      if (loaderState.failNextConstruct) {
        loaderState.failNextConstruct = false
        throw new Error('transient controller load failure')
      }
      super(deps)
      loaderState.constructed += 1
    }
  }
  return { ...actual, RuntimeRepositorySparsePresets: FailingOnceSparsePresets }
})

describe('lazy-runtime-host-controllers', () => {
  beforeEach(() => {
    loaderState.failNextConstruct = false
    loaderState.constructed = 0
  })

  it('clears the cached loading promise when initialization fails so retries succeed', async () => {
    loaderState.failNextConstruct = true
    const lazy = new LazyRuntimeRepositorySparsePresets({
      getStore: () => null,
      resolveRepo: async () => {
        throw new Error('unexpected resolveRepo call')
      }
    })

    await expect(lazy.list('repo-1')).rejects.toThrow('transient controller load failure')
    expect(loaderState.constructed).toBe(0)

    await expect(lazy.list('repo-1')).rejects.toThrow('runtime_unavailable')
    expect(loaderState.constructed).toBe(1)
  })
})
