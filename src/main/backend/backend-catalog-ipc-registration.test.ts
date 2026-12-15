import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { BACKEND_CATALOG_IPC_INVOKE_CHANNELS } from '../../shared/backend/backend-catalog-ipc-channels'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerBackendCatalogIpcHandlers } from './backend-catalog-ipc-registration'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'

vi.mock('../window/app-window-routing', () => {
  throw new Error('Backend catalog loaded desktop window routing')
})
vi.mock('electron', () => {
  throw new Error('Backend catalog loaded Electron')
})

it('shares one catalog between desktop and runtime mutations and broadcasts each change once', async () => {
  testState.dir = await mkdtemp(join(tmpdir(), 'backend-catalog-'))
  const store = createStore()
  store.addRepo(makeRepo({ path: testState.dir }))
  const runtime = new OrcaRuntimeService(store)
  const host = createBackendCoreIpcHost()
  const registered = new Set<string>()
  const events: unknown[] = []
  const dispose = registerBackendCatalogIpcHandlers({
    registrar: {
      handle(channel, listener) {
        registered.add(channel)
        host.registrar.handle(channel, listener)
      }
    },
    runtime,
    store,
    hasLiveDesktopRenderer: () => host.syntheticSenderCount() > 0,
    hostSend: async (sender, channel, args) => {
      events.push([sender, channel, args])
    }
  })
  const invoke = (
    channel: (typeof BACKEND_CATALOG_IPC_INVOKE_CHANNELS)[number],
    ...args: unknown[]
  ) => host.invoke({ channel, args, senderId: 41 }, new AbortController().signal)
  try {
    expect(registered.size).toBe(55)
    expect(registered).toEqual(new Set(BACKEND_CATALOG_IPC_INVOKE_CHANNELS))
    await invoke('projectGroups:create', { name: 'Desktop' })
    await runtime.createProjectGroup({ name: 'Remote' })
    expect(await invoke('projectGroups:list')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Desktop' }),
        expect.objectContaining({ name: 'Remote' })
      ])
    )
    const preset = await invoke('sparsePresets:save', {
      repoId: 'r1',
      name: 'Docs',
      directories: ['docs']
    })
    expect(await invoke('sparsePresets:list', { repoId: 'r1' })).toEqual([preset])
    expect(events).toEqual([
      [null, 'repos:changed', []],
      [null, 'repos:changed', []],
      [null, 'sparsePresets:changed', [{ repoId: 'r1' }]]
    ])
  } finally {
    dispose()
    host.dispose()
    await closeTestStores()
    await rm(testState.dir, { recursive: true, force: true })
  }
})
