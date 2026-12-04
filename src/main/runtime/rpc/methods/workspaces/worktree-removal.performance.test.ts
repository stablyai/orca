import { mkdir, mkdtemp, realpath } from 'node:fs/promises'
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
import { closeWorktreeRemovalRecords } from '../../../../workspaces/removal/worktree-removal-table'
import { loadWorktreeRemovalRecordsForStore } from '../../../../workspaces/removal/worktree-removal-records-load'
import { OrcaRuntimeService } from '../../../orca-runtime'
import {
  lifecycleWorkspaceKey,
  withRevalidatedWorkerScope
} from '../../../workspaces/lifecycle/workspace-worker-lifecycle'
import type { RpcResponse } from '../../core'
import { RpcDispatcher } from '../../dispatcher'
import { WORKTREE_METHODS } from './worktree'

installRealWorkerThreadChildProcesses()

afterEach(async () => {
  vi.useRealTimers()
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
