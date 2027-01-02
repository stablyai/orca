import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { createTestStore } from '../../../testing/app-store-test-fixture'
import { omitSparsePresetsForRepos, sparsePresetCacheKey } from './sparse-presets'

const { callRuntimeRpc } = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('../../../../runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeRpc
}))

const local: Repo = {
  id: 'web-app',
  path: '/src/web-app',
  displayName: 'web-app',
  badgeColor: 'gray',
  addedAt: 0,
  executionHostId: 'local'
}
const server: Repo = { ...local, executionHostId: 'runtime:build-box' }
const preset = { id: 'p1', repoId: 'web-app', name: 'api', directories: ['api'] }
const localKey = sparsePresetCacheKey('web-app', 'local')
const serverKey = sparsePresetCacheKey('web-app', 'runtime:build-box')
const localRemove = vi.fn()

describe('sparse presets of same-id repos on two hosts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('window', {
      api: { sparsePresets: { list: async () => [preset], remove: localRemove } }
    })
    callRuntimeRpc.mockResolvedValue({ presets: [preset] })
  })

  it('deletes on the server only, leaving this computer’s preset alone', async () => {
    const store = createTestStore()
    store.setState({ repos: [local, server] })
    await store.getState().fetchSparsePresets('web-app', 'local')
    await store.getState().fetchSparsePresets('web-app', 'runtime:build-box')

    await store
      .getState()
      .removeSparsePreset({ repoId: 'web-app', hostId: 'runtime:build-box', presetId: 'p1' })

    expect(callRuntimeRpc).toHaveBeenLastCalledWith(
      { kind: 'environment', environmentId: 'build-box' },
      'repo.removeSparsePreset',
      { repo: 'id:web-app', presetId: 'p1' },
      { timeoutMs: 15_000 }
    )
    expect(localRemove).not.toHaveBeenCalled()
    expect(store.getState().sparsePresetsByRepo[localKey]).toEqual([preset])
    expect(store.getState().sparsePresetsByRepo[serverKey]).toEqual([])
  })

  it('puts back only the preset whose delete failed, keeping one saved meanwhile', async () => {
    const store = createTestStore()
    store.setState({ repos: [server] })
    const target = { repoId: 'web-app', hostId: 'runtime:build-box' } as const
    await store.getState().fetchSparsePresets(target.repoId, target.hostId)

    const lost = Promise.withResolvers<never>()
    callRuntimeRpc.mockReturnValueOnce(lost.promise)
    const removal = store.getState().removeSparsePreset({ ...target, presetId: 'p1' })
    const saved = { ...preset, id: 'p2', name: 'web' }
    callRuntimeRpc.mockResolvedValueOnce({ preset: saved })
    await store.getState().saveSparsePreset({ ...target, name: 'web', directories: ['api'] })
    lost.reject(new Error('timed out'))

    await expect(removal).rejects.toThrow('timed out')
    expect(store.getState().sparsePresetsByRepo[serverKey]).toEqual([preset, saved])
  })

  it('drops only the removed host’s cache, and keeps a bucket its SSH twin still uses', () => {
    const ssh: Repo = { ...local, executionHostId: 'ssh:dev' }
    const state = {
      repos: [local, ssh, server],
      sparsePresetsByRepo: { [localKey]: [], [serverKey]: [] },
      sparsePresetsLoadingByRepo: {},
      sparsePresetsLoadStatusByRepo: {},
      sparsePresetsErrorByRepo: {}
    }

    expect(omitSparsePresetsForRepos(state, [local, ssh])).toEqual({
      sparsePresetsByRepo: { [localKey]: [] }
    })
    expect(omitSparsePresetsForRepos(state, [ssh, server])).toEqual({})
  })
})
