import { mkdir, mkdtemp, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { afterEach, expect, it, vi } from 'vitest'
import { removeTree } from '../../../../../shared/file-write/windows-transient-lock-removal'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { hostWorktreeTarget } from '../../../../../shared/worktree/host-qualified-identity'
import { composeWorktreeId } from '../../../../../shared/worktree/id'
import type { GitWorktreeInfo } from '../../../../../shared/worktree/types'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../../persistence/persistence-test-harness'
import { LocalPtyProvider } from '../../../../providers/local-pty/local-pty-provider'
import { installRealWorkerThreadChildProcesses } from '../../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals
} from '../../../../workspaces/removal/worktree-removal-table'
import { loadWorktreeRemovalRecordsForStore } from '../../../../workspaces/removal/worktree-removal-records-load'
import { OrcaRuntimeService } from '../../../orca-runtime'
import {
  lifecycleWorkspaceKey,
  withRevalidatedWorkerScope
} from '../../../workspaces/lifecycle/workspace-worker-lifecycle'
import type { RpcResponse } from '../../core'
import { RpcDispatcher } from '../../dispatcher'
import { WORKTREE_METHODS } from './worktree'

import { FOLDER_WORKSPACE_METHODS } from './folder-workspace'
import { interruptedLocalWorktreeRemovalJob } from '../../../workspaces/removal/runtime-interrupted-local-worktree-removal'
import { WORKTREE_ARCHIVE_METHODS } from './worktree-archive-methods'
import { WorkspaceLifecycleQueue } from '../../../workspaces/lifecycle/workspace-lifecycle-queue'
import * as removalOwners from '../../../../workspaces/removal/worktree-removal-repo-owner'
import * as workspaceHooks from '../../../../workspace-hooks/hooks'
import { registerWorktreeRemovalHandlers } from '../../../../ipc/worktrees/removal/register-worktree-removal-handlers'
import { registerWorktreeForgetHandlers } from '../../../../ipc/worktrees/removal/register-worktree-forget-handlers'
import type { IpcHandleListener } from '../../../../ipc/lazy-ipc-handle-group'
import type { WorktreeIpcContext } from '../../../../ipc/worktrees/worktree-ipc-context'
import { requestWorktreeRemoval } from '../../../../../cli/workspaces/worktree-removal-request'
import type { RuntimeClient } from '../../../../../cli/runtime/client'
import type { RuntimeCallOptions } from '../../../../../cli/runtime/connection/types'
import { WORKTREE_RUNTIME_CAPABILITIES } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { deleteCheckedWorkspace } from '../../../../workspaces/cleanup/workspace-cleanup-checked-deletion'
import { buildBotAutomationIndex } from '../../../../workspaces/cleanup/workspace-cleanup-bot-automation-index'
import type { WorkspaceCleanupWorkspace } from '../../../../workspaces/cleanup/workspace-cleanup-run-evidence'

vi.mock('electron', () => ({ ipcMain: {} }))

installRealWorkerThreadChildProcesses()

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await closeWorktreeRemovalRecords()
  await closeTestStores()
  await removeTree(testState.dir)
})

class SeededRemovalRuntime extends OrcaRuntimeService {
  readonly lookups = { fleet: 0, owner: 0 }

  constructor(
    store: ReturnType<typeof createStore>,
    private readonly rows: ReadonlyMap<string, GitWorktreeInfo[]>
  ) {
    const provider = new LocalPtyProvider()
    super(store, undefined, { getLocalProvider: () => provider })
  }

  protected override async listResolvedWorktrees() {
    this.lookups.fleet++
    return super.listResolvedWorktrees()
  }

  protected override async resolveExplicitWorktreeIdScoped(
    ...args: Parameters<OrcaRuntimeService['resolveExplicitWorktreeIdScoped']>
  ) {
    this.lookups.owner++
    return super.resolveExplicitWorktreeIdScoped(...args)
  }

  protected override async listRepoWorktreesForResolution(repo: Repo) {
    return { ok: true as const, worktrees: this.rows.get(repo.id) ?? [] }
  }
}

async function seedRemovalFleet(size: number) {
  vi.useFakeTimers({ toFake: ['Date'] })
  testState.dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-removal-perf-')))
  const repo = makeRepo({ id: 'owner', path: join(testState.dir, 'owner') })
  const unrelated = makeRepo({ id: 'other', path: join(testState.dir, 'other') })
  await mkdir(repo.path)
  for (const args of [
    ['init', '-q'],
    ['-c', 'user.name=T', '-c', 'user.email=t@e.invalid', 'commit', '--allow-empty', '-qm', 'seed']
  ]) {
    expect((await runProcess({ program: 'git', args, cwd: repo.path })).code).toBe(0)
  }

  const store = createStore()
  await loadWorktreeRemovalRecordsForStore(store)
  store.addRepo(repo)
  store.addRepo(unrelated)
  const row = (root: string, index: number): GitWorktreeInfo => ({
    path: index === 0 ? root : join(root, 'linked', String(index)),
    head: 'a'.repeat(40),
    branch: `refs/heads/seeded-${index}`,
    isMainWorktree: index === 0,
    isBare: false
  })
  const ownerCount = (size * 2) / 5
  const catalogs = new Map([
    [repo.id, Array.from({ length: ownerCount }, (_, i) => row(repo.path, i))],
    [unrelated.id, Array.from({ length: size - ownerCount }, (_, i) => row(unrelated.path, i))]
  ])
  return { store, repo, catalogs }
}

it.each([750, 7_500])(
  'matches unguarded stale-ID removal resolution counts with %i catalog rows',
  async (size) => {
    const { store, repo, catalogs } = await seedRemovalFleet(size)

    for (const guardChildWorkers of [false, true]) {
      const runtime = new SeededRemovalRuntime(store, catalogs)
      const rpc = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })
      const id = composeWorktreeId(repo.id, join(testState.dir, String(guardChildWorkers)))
      store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), { instanceId: id })
      await expect(
        rpc.dispatch({
          id: 'force-stale',
          authToken: 'test',
          method: 'worktree.rm',
          params: {
            worktree: `id:${id}`,
            hostId: 'local',
            force: true,
            ...(guardChildWorkers ? { guardChildWorkers: true } : {})
          }
        })
      ).resolves.toMatchObject({ ok: true, result: { removed: true } })
      expect(store.getWorktreeMeta(id)).toBeUndefined()
      expect(runtime.lookups).toEqual({ fleet: 0, owner: 1 })
    }
  }
)

it.each([750, 7_500])(
  'matches one warm fleet lookup for named and path removals with %i catalog rows',
  async (size) => {
    const { store, repo, catalogs } = await seedRemovalFleet(size)
    for (const [index, kind] of [
      [1, 'name'],
      [2, 'path']
    ] as const) {
      const path = catalogs.get(repo.id)![index].path
      const id = composeWorktreeId(repo.id, path)
      const displayName = `remove-${kind}`
      await mkdir(join(repo.path, 'linked'), { recursive: true })
      expect(
        (
          await runProcess({
            program: 'git',
            args: ['worktree', 'add', '-qb', displayName, path],
            cwd: repo.path
          })
        ).code
      ).toBe(0)
      store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), { displayName })

      const runtime = new SeededRemovalRuntime(store, catalogs)
      const rpc = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })
      const selector = kind === 'name' ? `name:${displayName}` : `path:${path}`
      await runtime.showManagedWorktree(selector)
      runtime.lookups.fleet = 0
      const reply = await rpc.dispatch({
        id: displayName,
        authToken: 'test',
        method: 'worktree.rm',
        params: {
          worktree: selector,
          ...(kind === 'name' ? { hostId: 'local' } : {}),
          force: true,
          guardChildWorkers: true
        }
      })
      expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, result: { removed: true } })
      expect(store.getWorktreeMeta(id)).toBeUndefined()
      expect(runtime.lookups).toEqual({ fleet: 1, owner: 0 })
    }
  }
)

it.each([100, 1_000])(
  'withdraws %i cancelled removal RPCs before their shared permit releases',
  async (size) => {
    testState.dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-removal-cancel-')))
    const store = createStore()
    const repo = makeRepo({ id: 'owner', path: testState.dir })
    store.addRepo(repo)
    const path = join(repo.path, 'parent')
    const id = composeWorktreeId(repo.id, path)
    const child = composeWorktreeId(repo.id, join(repo.path, 'child'))
    const runtime = new SeededRemovalRuntime(
      store,
      new Map([
        [
          repo.id,
          [
            {
              path,
              head: 'a'.repeat(40),
              branch: 'refs/heads/parent',
              isMainWorktree: false,
              isBare: false
            }
          ]
        ]
      ])
    )
    const parent = await runtime.showManagedWorktree(`id:${id}`, 'local')
    let lineageReads = 0
    const resolveTarget = vi
      .spyOn(runtime, 'resolveWorktreeRemovalTarget')
      .mockImplementation(async (_selector, _host, deferLineage) => {
        deferLineage?.(async () => {
          lineageReads++
          return { ...parent, childWorktreeIds: [child] }
        })
        return { id, repoId: repo.id, path, instanceId: parent.instanceId, registered: parent }
      })
    vi.spyOn(runtime, 'readLiveWorkerWorktrees').mockResolvedValue([
      { worktreeId: child, hostId: 'local' }
    ])
    const rpc = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })
    const remove = (requestId: string, signal?: AbortSignal) =>
      rpc.dispatch(
        {
          id: requestId,
          authToken: 'test',
          method: 'worktree.rm',
          params: { worktree: `id:${id}`, hostId: 'local', guardChildWorkers: true }
        },
        { signal }
      )
    const drainTurn = () => new Promise<void>((resolve) => setImmediate(resolve))
    const key = lifecycleWorkspaceKey(id, 'local')
    const controllers = Array.from({ length: size }, () => new AbortController())
    let cancelled: Promise<RpcResponse[]> | undefined
    let surviving: Promise<RpcResponse> | undefined

    try {
      await withRevalidatedWorkerScope(
        runtime,
        () => [key],
        async () => {
          cancelled = Promise.all(
            controllers.map(({ signal }, i) => remove(`abandoned-${i}`, signal))
          )
          await drainTurn()
          expect(resolveTarget).toHaveBeenCalledTimes(size)
          expect(lineageReads).toBe(0)

          for (const controller of controllers.toReversed()) {
            controller.abort()
          }
          const replies = await Promise.race([cancelled, drainTurn()])
          expect(
            replies?.every((reply) => !reply.ok && reply.error.message.includes('aborted'))
          ).toBe(true)
          expect(lineageReads).toBe(0)

          // Withdrawn writers must stop blocking another shared admission before the first releases.
          const shared = withRevalidatedWorkerScope(
            runtime,
            () => [key],
            () => 'admitted'
          )
          await expect(Promise.race([shared, drainTurn()])).resolves.toBe('admitted')
          surviving = remove('still-connected')
          await drainTurn()
          expect(lineageReads).toBe(0)
        }
      )

      await expect(surviving).resolves.toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('Children may have live workers') }
      })
      expect(lineageReads).toBe(1)
    } finally {
      await cancelled
      await surviving
    }
  }
)

it.each([750, 7_500])(
  'does not repeat catalog or owner selection across removal entry points with %i rows',
  async (size) => {
    const { store, repo, catalogs } = await seedRemovalFleet(size)
    const owner = vi.spyOn(removalOwners, 'resolveWorktreeRemovalRepoOwner')
    const hook = vi
      .spyOn(workspaceHooks, 'runHook')
      .mockResolvedValue({ success: true, output: '' })
    vi.spyOn(workspaceHooks, 'getEffectiveHooks').mockReturnValue({
      scripts: { setup: '', archive: 'fixture' }
    })
    const paths = Array.from({ length: 14 }, (_, index) => {
      const name = `entry-${index}`
      const path = join(repo.path, 'linked', String(index + 1))
      const id = composeWorktreeId(repo.id, path)
      return { name, path, id }
    })
    await mkdir(join(repo.path, 'linked'), { recursive: true })
    const runtime = new SeededRemovalRuntime(store, catalogs)
    Object.defineProperty(runtime, 'workspaceLifecycle', { value: new WorkspaceLifecycleQueue() })
    const rpc = new RpcDispatcher({
      runtime,
      methods: [...WORKTREE_METHODS, ...WORKTREE_ARCHIVE_METHODS, ...FOLDER_WORKSPACE_METHODS]
    })
    const dispatch = (method: string, params: unknown) =>
      rpc.dispatch({ id: 'entry', authToken: 'test', method, params })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The deletion handler uses only the seeded window, runtime, store and request registry.
    const ipcContext = {
      store,
      runtime,
      mainWindow: { isDestroyed: () => true },
      worktreeRemovalsInFlight: new Map()
    } as unknown as WorktreeIpcContext
    const handlers = new Map<string, IpcHandleListener>()
    const ipc = {
      handle: (channel: string, listener: IpcHandleListener) => handlers.set(channel, listener)
    }
    registerWorktreeRemovalHandlers(ipcContext, ipc)
    registerWorktreeForgetHandlers(ipcContext, ipc)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The registered removal handlers never read their event.
    const event = {} as Parameters<IpcHandleListener>[0]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The CLI request helper only needs call and these two runtime identity fields.
    const client = {
      isRemote: false,
      call: async (method: string, params: unknown, options?: RuntimeCallOptions) => {
        const selected =
          options?.requestSelection?.paramsForStatus({
            capabilities: WORKTREE_RUNTIME_CAPABILITIES
          }) ?? params
        const result = await dispatch(method, selected)
        if (!result.ok) {
          throw new Error(result.error.message)
        }
        return result
      }
    } as unknown as RuntimeClient

    const run = async (
      entry: string,
      index: number,
      select: { fleet: number; owner: number; scope: number },
      remove: (checkout: (typeof paths)[number]) => Promise<unknown>
    ) => {
      const checkout = paths[index]
      const { name, path, id } = checkout
      expect(
        (
          await runProcess({
            program: 'git',
            cwd: repo.path,
            args: ['worktree', 'add', '-qb', name, path]
          })
        ).code
      ).toBe(0)
      store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), { displayName: name })
      runtime.invalidateResolvedWorktreeCache()
      await runtime.showManagedWorktree(`path:${path}`)
      runtime.lookups.fleet = runtime.lookups.owner = 0
      owner.mockClear()
      hook.mockClear()
      await remove(checkout)
      expect(
        await stat(path).then(
          () => true,
          () => false
        ),
        entry
      ).toBe(false)
      expect(
        {
          fleet: runtime.lookups.fleet,
          owner: owner.mock.calls.length,
          scope: runtime.lookups.owner
        },
        entry
      ).toEqual(select)
    }

    await run('CLI named', 0, { fleet: 1, owner: 1, scope: 0 }, async ({ name }) => {
      await expect(
        requestWorktreeRemoval(client, {
          worktree: `name:${name}`,
          force: true,
          runHooks: false,
          allowFailedArchiveHook: false
        })
      ).resolves.toMatchObject({ result: { removed: true } })
    })
    await run(
      'unguarded RPC path with hooks',
      1,
      { fleet: 1, owner: 1, scope: 0 },
      async ({ path }) => {
        await expect(
          dispatch('worktree.rm', {
            worktree: `path:${path}`,
            force: true,
            waitForBackgroundRemoval: true,
            runHooks: true
          })
        ).resolves.toMatchObject({ ok: true, result: { removed: true } })
        expect(hook).toHaveBeenCalledTimes(1)
      }
    )
    await run('archive RPC', 2, { fleet: 1, owner: 1, scope: 0 }, async ({ name, id }) => {
      await expect(
        dispatch('worktree.archive', { worktree: `name:${name}` })
      ).resolves.toMatchObject({
        ok: true,
        result: { worktreeId: id, branch: name }
      })
    })
    await run('direct archive', 3, { fleet: 0, owner: 1, scope: 1 }, async ({ id, name }) => {
      await expect(
        runtime.archiveManagedWorktree(`id:${id}`, { hostId: 'local' })
      ).resolves.toMatchObject({ worktreeId: id, branch: name })
    })
    await run('IPC with hook', 4, { fleet: 0, owner: 1, scope: 0 }, async ({ id }) => {
      await handlers.get('worktrees:remove')!(event, {
        worktreeId: id,
        hostId: 'local',
        force: true
      })
      expect(hook).toHaveBeenCalledTimes(1)
    })
    await run('IPC no hook', 5, { fleet: 0, owner: 1, scope: 0 }, async ({ id }) => {
      await handlers.get('worktrees:remove')!(event, {
        worktreeId: id,
        hostId: 'local',
        force: true,
        skipArchive: true
      })
      expect(hook).not.toHaveBeenCalled()
    })
    for (const [index, action] of [
      [6, 'delete'],
      [7, 'archive']
    ] as const) {
      await run(
        `cleanup ${action}`,
        index,
        { fleet: 0, owner: 0, scope: 0 },
        async ({ id, path, name }) => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The checked removal uses only the already selected checkout and its repo.
          const workspace = {
            repo,
            repoOwnerCount: 1,
            ref: {
              worktreeId: id,
              path,
              repoId: repo.id,
              executionHostId: 'local',
              repoName: repo.displayName,
              displayName: name,
              branch: name
            }
          } as WorkspaceCleanupWorkspace
          await expect(
            deleteCheckedWorkspace({
              runtime,
              store,
              workspace,
              recheck: { action, reason: 'merged' },
              readAutomationIndex: () => buildBotAutomationIndex(store)
            })
          ).resolves.toMatchObject({ outcome: action === 'delete' ? 'removed' : 'archived' })
        }
      )
    }
    for (const [index, ipcEntry] of [
      [8, false],
      [9, true]
    ] as const) {
      await run(
        ipcEntry ? 'IPC nested' : 'RPC nested',
        index,
        { fleet: 0, owner: 1, scope: ipcEntry ? 0 : 1 },
        async ({ id, path, name }) => {
          const child = join(path, 'nested')
          const branch = `${name}-nested`
          expect(
            (
              await runProcess({
                program: 'git',
                cwd: repo.path,
                args: ['worktree', 'add', '-qb', branch, child]
              })
            ).code
          ).toBe(0)
          const head = (
            await runProcess({ program: 'git', cwd: repo.path, args: ['rev-parse', 'HEAD'] })
          ).stdout.trim()
          const approvedNestedWorktrees = [
            { path, head, branch: `refs/heads/${name}` },
            { path: child, head, branch: `refs/heads/${branch}` }
          ]
          if (ipcEntry) {
            await handlers.get('worktrees:remove')!(event, {
              worktreeId: id,
              hostId: 'local',
              force: true,
              skipArchive: true,
              approvedNestedWorktrees
            })
            return
          }
          await expect(
            dispatch('worktree.rm', {
              worktree: `id:${id}`,
              hostId: 'local',
              force: true,
              waitForBackgroundRemoval: true,
              approvedNestedWorktrees
            })
          ).resolves.toMatchObject({ ok: true, result: { removed: true } })
        }
      )
    }
    await run('runtime direct remove', 10, { fleet: 0, owner: 1, scope: 1 }, ({ id }) =>
      runtime.removeManagedWorktree(`id:${id}`, {
        hostId: 'local',
        force: true,
        waitForBackgroundRemoval: true
      })
    )
    const stalePath = join(repo.path, 'missing')
    const staleId = composeWorktreeId(repo.id, stalePath)
    const record = {
      worktreeId: staleId,
      repoId: repo.id,
      repoPath: repo.path,
      worktreePath: stalePath,
      branch: '',
      head: '',
      deleteBranch: false,
      force: true,
      requestedAt: Date.now()
    }
    store.setWorktreeMeta(hostWorktreeTarget({ id: staleId, hostId: 'local' }), {
      instanceId: staleId
    })
    failedWorktreeRemovals.set(staleId, {
      ...record,
      failure: { message: 'seeded interruption', failedAt: Date.now() }
    })
    runtime.lookups.fleet = runtime.lookups.owner = 0
    owner.mockClear()
    await expect(
      dispatch('worktree.rm', {
        worktree: `id:${staleId}`,
        hostId: 'local',
        force: true,
        waitForBackgroundRemoval: true
      })
    ).resolves.toMatchObject({ ok: true, result: { removed: true } })
    expect(store.getWorktreeMeta(staleId)).toBeUndefined()
    expect({ ...runtime.lookups, repo: owner.mock.calls.length }).toEqual({
      fleet: 0,
      owner: 1,
      repo: 1
    })

    runtime.lookups.fleet = runtime.lookups.owner = 0
    owner.mockClear()
    await interruptedLocalWorktreeRemovalJob(record, {
      store,
      acquireWatcherRemoval: async () => ({ finish: async () => {} }),
      closeWatchers: async () => {},
      preservedBranchCleanup: { preserveHead: (result) => result ?? {}, remember: () => {} },
      purge: () => {},
      onRemoved: () => {},
      publish: () => {}
    }).run(new AbortController().signal)
    expect({ ...runtime.lookups, repo: owner.mock.calls.length }).toEqual({
      fleet: 0,
      owner: 0,
      repo: 1
    })

    const folder = store.createFolderWorkspace({
      projectGroupId: store.createProjectGroup({ name: 'Fixture', createdFrom: 'manual' }).id,
      folderPath: testState.dir
    })
    runtime.lookups.fleet = runtime.lookups.owner = 0
    owner.mockClear()
    await expect(
      dispatch('folderWorkspace.delete', {
        folderWorkspaceId: folder.id,
        requireUniqueId: true,
        guardChildWorkers: true,
        reportDetachedChildren: true
      })
    ).resolves.toMatchObject({ ok: true, result: { deleted: true } })
    expect({ ...runtime.lookups, repo: owner.mock.calls.length }).toEqual({
      fleet: 0,
      owner: 0,
      repo: 0
    })

    const forgotten = paths[11]
    expect(
      (
        await runProcess({
          program: 'git',
          cwd: repo.path,
          args: ['worktree', 'add', '-qb', forgotten.name, forgotten.path]
        })
      ).code
    ).toBe(0)
    store.setWorktreeMeta(hostWorktreeTarget({ id: forgotten.id, hostId: 'local' }), {
      instanceId: forgotten.id
    })
    owner.mockClear()
    await handlers.get('worktrees:forgetLocal')!(event, {
      worktreeId: forgotten.id,
      hostId: 'local'
    })
    expect(await stat(forgotten.path)).toBeDefined()
    expect(store.getWorktreeMeta(forgotten.id)).toBeUndefined()
    expect({ ...runtime.lookups, repo: owner.mock.calls.length }).toEqual({
      fleet: 0,
      owner: 0,
      repo: 1
    })
    const selected = paths.slice(12)
    for (const { id, path, name } of selected) {
      expect(
        (
          await runProcess({
            program: 'git',
            cwd: repo.path,
            args: ['worktree', 'add', '-qb', name, path]
          })
        ).code
      ).toBe(0)
      store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), { instanceId: id })
    }
    owner.mockClear()
    await Promise.all(
      selected.map(({ id }) =>
        handlers.get('worktrees:remove')!(event, {
          worktreeId: id,
          hostId: 'local',
          force: true,
          skipArchive: true
        })
      )
    )
    expect(selected.every(({ id }) => store.getWorktreeMeta(id) === undefined)).toBe(true)
    expect({ ...runtime.lookups, repo: owner.mock.calls.length }).toEqual({
      fleet: 0,
      owner: 0,
      repo: 2
    })
  }
)
