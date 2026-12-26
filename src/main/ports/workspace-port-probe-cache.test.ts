import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import {
  getRuntimeFolderWorkspaceInstanceId,
  mergeRuntimeFolderWorkspace
} from '../runtime/workspaces/catalog/runtime-folder-workspace'
import { getStoreWorkspacePortProbes, killWorkspacePort } from './workspace-port-ownership'
import * as platformScanner from './local-workspace-platform-port-scanner'

let workDir: string

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-port-cache-store-'))
  workDir = mkdtempSync(join(tmpdir(), 'orca-port-cache-fs-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
  rmSync(workDir, { recursive: true, force: true })
})

describe('workspace-port-probe-cache', () => {
  function localListener() {
    const store = createStore()
    const target = hostWorktreeTarget({ id: `repo::${workDir}`, hostId: 'local' })
    store.addRepo(makeRepo({ id: 'repo', path: workDir }))
    store.setWorktreeMeta(target, { displayName: 'App', instanceId: 'initial' })
    const request = { pid: 42, port: 5173 }
    const listener = { host: '127.0.0.1', cwd: workDir, ...request }
    vi.spyOn(process, 'kill').mockReturnValue(true)
    return { store, target, request, listener }
  }

  it('allows RPC Stop only while the stored folder still owns the runtime task root', async () => {
    const store = createStore()
    const repo = makeRepo({ kind: 'folder', path: join(workDir, 'project') })
    store.addRepo(repo)
    const id = getRuntimeFolderWorkspaceInstanceId(repo, '11111111-1111-4111-8111-111111111111')
    const target = hostWorktreeTarget({ id, hostId: 'local' })
    const root = join(workDir, 'task')
    mkdirSync(root)
    const meta = store.setWorktreeMeta(target, { taskFolderRoot: root })
    const runtime = mergeRuntimeFolderWorkspace(repo, id, meta)
    const request = { pid: 42, port: 5173 }
    vi.spyOn(process, 'kill').mockReturnValue(true)
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts').mockResolvedValue({
      metadataAvailable: true,
      ports: [{ ...request, host: '127.0.0.1', cwd: root }]
    })
    expect(await killWorkspacePort(store, request, () => [runtime])).toEqual({ ok: true })
    store.setWorktreeMeta(target, { taskFolderRoot: join(workDir, 'moved') })
    expect((await killWorkspacePort(store, request, () => [runtime])).ok).toBe(false)
  })

  it.each([
    [1000, 1000, true],
    [1000, 2000, false],
    [undefined, undefined, false]
  ] as const)(
    'checks a retitled listener against start times %s and %s',
    async (before, after, ok) => {
      const { store, listener } = localListener()
      // Keep the synthetic PID outside Linux's PID range so /proc cannot supply a start time.
      const server = { ...listener, pid: 2_147_483_647, socketId: '123' }
      vi.spyOn(platformScanner, 'scanPlatformListeningPorts')
        .mockResolvedValueOnce({
          metadataAvailable: true,
          ports: [
            { ...server, creationTimeMs: before, processName: 'node', commandLine: 'node vite' }
          ]
        })
        .mockResolvedValueOnce({
          metadataAvailable: true,
          ports: [
            { ...server, creationTimeMs: after, processName: 'vite', commandLine: 'vite ready' }
          ]
        })
      expect((await killWorkspacePort(store, server)).ok).toBe(ok)
    }
  )

  it.each([true, false])(
    'allows Stop after a cwd change only inside the workspace (%s)',
    async (inside) => {
      const { store, request, listener } = localListener()
      const server = {
        ...listener,
        socketId: '123',
        creationTimeMs: 1000,
        commandLine: `node "${join(workDir, 'server.js')}"`
      }
      const cwd = inside ? join(workDir, 'src') : join(workDir, '..', 'other')
      vi.spyOn(platformScanner, 'scanPlatformListeningPorts')
        .mockResolvedValueOnce({ metadataAvailable: true, ports: [server] })
        .mockResolvedValueOnce({ metadataAvailable: true, ports: [{ ...server, cwd }] })
      expect((await killWorkspacePort(store, request)).ok).toBe(inside)
    }
  )

  it('refuses Stop if a PID stops owning the port during the second catalog read', async () => {
    const { store, request, listener } = localListener()
    let listening = true
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts').mockImplementation(async () => ({
      metadataAvailable: true,
      ports: listening ? [listener] : []
    }))
    let reads = 0
    const stop = await killWorkspacePort(store, request, async () => {
      if (++reads === 2) {
        listening = false
      }
      return getStoreWorkspacePortProbes(store)
    })
    expect(stop.ok).toBe(false)
  })

  it('refuses Stop when the same workspace path changes instance during the final listener check', async () => {
    const { store, target, request, listener } = localListener()
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts')
      .mockResolvedValueOnce({ metadataAvailable: true, ports: [listener] })
      .mockImplementationOnce(async () => {
        store.setWorktreeMeta(target, { instanceId: 'replacement' })
        return { metadataAvailable: true, ports: [listener] }
      })
    expect((await killWorkspacePort(store, request)).ok).toBe(false)
  })

  it('never authorizes a local listener from a paired repo or a paired metadata row', async () => {
    const store = createStore()
    store.addRepo(makeRepo({ id: 'paired', path: workDir, executionHostId: 'runtime:pc' }))
    store.addRepo(makeRepo({ id: 'local', path: join(workDir, 'local') }))
    store.setWorktreeMeta(hostWorktreeTarget({ id: `paired::${workDir}`, hostId: 'local' }), {})
    store.setWorktreeMeta(hostWorktreeTarget({ id: `local::${workDir}`, hostId: 'runtime:pc' }), {})
    expect(getStoreWorkspacePortProbes(store)).toEqual([])
  })
})
