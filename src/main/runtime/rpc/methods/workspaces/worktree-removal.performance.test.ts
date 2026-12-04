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

it.each([750, 7_500])(
  'matches unguarded stale-ID removal resolution counts with %i catalog rows',
  async (size) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    testState.dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-removal-perf-')))
    const repo = makeRepo({ id: 'owner', path: join(testState.dir, 'owner') })
    const unrelated = makeRepo({ id: 'other', path: join(testState.dir, 'other') })
    await mkdir(repo.path)
    for (const args of [
      ['init', '-q'],
      [
        '-c',
        'user.name=T',
        '-c',
        'user.email=t@e.invalid',
        'commit',
        '--allow-empty',
        '-qm',
        'seed'
      ]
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
