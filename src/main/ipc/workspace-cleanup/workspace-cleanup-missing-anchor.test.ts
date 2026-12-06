import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { REGISTRATION_ONLY_REMOVAL_REFUSAL } from '../../../shared/worktree/removal/removal'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import {
  resolveLinkedWorktreeAdminDir,
  stageAndDisposeLinkedWorktreeAdminDir
} from '../../git/worktrees/removal/missing-worktree-registration-removal'
import {
  closeTestStores,
  createStore,
  testState,
  writeDataFile
} from '../../persistence/persistence-test-harness'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../workspaces/removal/worktree-removal-table'
import { loadWorktreeRemovalRecords } from '../../workspaces/removal/worktree-background-removal'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import type { WorktreeIpcContext } from '../worktrees/worktree-ipc-context'
import { executeWorktreeRemoval } from '../worktrees/removal/execute-worktree-removal'
import { registrationRemovalMetadata } from '../../workspaces/removal/worktree-removal-repo-owner'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))
installRealWorkerThreadChildProcesses()
const execFileAsync = promisify(execFile)

class AnchorRuntime extends OrcaRuntimeService {
  constructor(
    store: RuntimeStore,
    private readonly onStop: () => void
  ) {
    super(store)
  }

  protected override async stopPtysForDestructiveWorktreeRemoval(): Promise<void> {
    await Promise.resolve()
    this.onStop()
  }
}

afterEach(async () => {
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await closeTestStores()
  if (testState.dir) {
    await removeTree(testState.dir)
  }
})

it('keeps missing Git task anchors and their persisted companion records on both receivers, including anchors added during teardown', async () => {
  testState.dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-missing-anchor-')))
  const repoPath = join(testState.dir, 'repo')
  const companion = join(testState.dir, 'companion')
  await mkdir(repoPath)
  await mkdir(companion)
  await writeFile(join(companion, 'keep.txt'), 'companion work')
  const git = async (args: string[]) =>
    (await execFileAsync('git', args, { cwd: repoPath })).stdout.trim()
  await git(['init', '-q'])
  await git([
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'seed'
  ])
  const repo: Repo = {
    id: 'r',
    path: repoPath,
    displayName: 'Fixture',
    badgeColor: '',
    addedAt: 0
  }
  writeDataFile({ schemaVersion: 1, repos: [repo] })
  const store = createStore()
  const records = join(testState.dir, 'records')
  await mkdir(records)
  await loadWorktreeRemovalRecords(records)
  const member: TaskFolderMemberCheckout = {
    memberId: 'member',
    displayName: 'Companion',
    kind: 'folder',
    sourcePath: companion,
    checkoutPath: companion,
    relativePath: 'companion'
  }
  const retained: { id: string; path: string }[] = []
  for (const route of ['ipc', 'runtime'] as const) {
    for (const late of [false, true]) {
      const name = `${route}-${late ? 'late' : 'initial'}`
      const path = join(testState.dir, name)
      const id = `${repo.id}::${path}`
      const target = hostWorktreeTarget({ id, hostId: 'local' })
      await git(['worktree', 'add', '-qb', name, path])
      await removeTree(path)
      const protect = () => {
        store.setWorktreeMeta(target, {
          taskFolderRoot: path,
          taskFolderMembers: [member]
        })
      }
      store.setWorktreeMeta(target, { comment: 'native record' })
      store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'ssh:other' }), {
        comment: 'other host'
      })
      if (!late) {
        protect()
      }
      const onStop = () => {
        if (late) {
          protect()
        }
      }
      const runtime = new AnchorRuntime(store, onStop)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the IPC receiver uses the real store/Git and only these teardown/publication ports.
      const context = {
        mainWindow: { isDestroyed: () => true },
        store,
        runtime: {
          acquireFileWatcherRemoval: async () => ({ finish: async () => {} }),
          closeFileWatchersForRemoval: async () => {},
          stopTerminalsForWorktree: async () => {
            await Promise.resolve()
            onStop()
            return { stopped: 0 }
          },
          clearOptimisticReconcileToken: () => {},
          publishWorktreeRemovalChange: () => {},
          releaseRemovedWorktreeHostSessions: () => {}
        },
        worktreeRemovalsInFlight: new Map(),
        options: {}
      } as unknown as WorktreeIpcContext
      const removal =
        route === 'ipc'
          ? executeWorktreeRemoval(
              context,
              { worktreeId: id, registrationOnly: true },
              repo,
              repo.id,
              path,
              'local'
            )
          : runtime.removeManagedWorktree(`id:${id}`, {
              registrationOnly: true,
              hostId: 'local',
              waitForBackgroundRemoval: true
            })
      await expect(removal).rejects.toThrow(REGISTRATION_ONLY_REMOVAL_REFUSAL)
      expect((await listWorktreesStrict(repoPath)).some((row) => row.path === path)).toBe(true)
      expect(await git(['rev-parse', `refs/heads/${name}`])).not.toBe('')
      expect(store.getWorktreeMetaForHost(id, 'local')?.taskFolderMembers?.[0].checkoutPath).toBe(
        companion
      )
      expect(store.getWorktreeMetaForHost(id, 'ssh:other')?.comment).toBe('other host')
      retained.push({ id, path })
    }
  }
  const stagedPath = join(testState.dir, 'staged-anchor')
  const stagedId = `${repo.id}::${stagedPath}`
  await git(['worktree', 'add', '-qb', 'staged-anchor', stagedPath])
  const { adminDir, adminOptions } = await resolveLinkedWorktreeAdminDir(repoPath, stagedPath, {})
  if (!adminDir) {
    throw new Error('Fixture worktree administration is missing')
  }
  await removeTree(stagedPath)
  store.setWorktreeMeta(hostWorktreeTarget({ id: stagedId, hostId: 'ssh:other' }), {
    comment: 'other host'
  })
  const { assertCanRemoveRegistration } = registrationRemovalMetadata(
    store,
    { repoId: repo.id, id: stagedId },
    'local',
    true
  )
  await expect(
    stageAndDisposeLinkedWorktreeAdminDir({
      repoPath,
      worktreePath: stagedPath,
      adminDir,
      adminOptions,
      options: {},
      force: false,
      verifyBeforeStage: async () => {},
      verifyAfterStage: async () => {
        store.setWorktreeMeta(hostWorktreeTarget({ id: stagedId, hostId: 'local' }), {
          taskFolderRoot: stagedPath,
          taskFolderMembers: [member]
        })
      },
      assertCanRemoveRegistration
    })
  ).rejects.toThrow(REGISTRATION_ONLY_REMOVAL_REFUSAL)
  expect((await listWorktreesStrict(repoPath)).some((row) => row.path === stagedPath)).toBe(true)
  retained.push({ id: stagedId, path: stagedPath })
  await store.flushAsync()
  await closeTestStores()
  const reopened = createStore()
  for (const { id } of retained) {
    expect(reopened.getWorktreeMetaForHost(id, 'local')?.taskFolderMembers?.[0].checkoutPath).toBe(
      companion
    )
    expect(reopened.getWorktreeMetaForHost(id, 'ssh:other')?.comment).toBe('other host')
  }
  expect(await readFile(join(companion, 'keep.txt'), 'utf8')).toBe('companion work')
})
