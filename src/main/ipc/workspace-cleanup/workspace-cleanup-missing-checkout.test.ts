// Real Git: Workspace Cleanup for a linked checkout whose directory was deleted outside Orca.
import { execFile } from 'node:child_process'
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '../../../shared/worktree/metadata/meta-persisted-defaults'
import { REGISTRATION_ONLY_REMOVAL_REFUSAL } from '../../../shared/worktree/removal/removal'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../workspaces/removal/worktree-removal-table'
import { loadWorktreeRemovalRecords } from '../../workspaces/removal/worktree-background-removal'
import type { WorktreeIpcContext } from '../worktrees/worktree-ipc-context'
import { executeWorktreeRemoval } from '../worktrees/removal/execute-worktree-removal'
import { scanWorkspaceCleanup } from './workspace-cleanup-scan'
import { isWorktreePathMissing } from '../../workspaces/removal/worktree-removal-safety'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

let scratchDir = ''
const stopTerminalsForWorktree = vi.fn(async () => ({ stopped: 0 }))

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
}

async function createRepo(): Promise<Repo> {
  const repoPath = join(scratchDir, 'repo')
  await mkdir(repoPath)
  await git(['init', '-q', '-b', 'main'], repoPath)
  await git(['config', 'user.email', 'cleanup@example.invalid'], repoPath)
  await git(['config', 'user.name', 'Cleanup'], repoPath)
  await git(['config', 'maintenance.auto', 'false'], repoPath)
  await git(['commit', '-q', '--allow-empty', '-m', 'seed'], repoPath)
  return { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
}

async function addDeletedCheckout(repo: Repo, name: string, locked = false): Promise<string> {
  const path = join(scratchDir, name)
  await git(['worktree', 'add', '-q', '-b', `feature/${name}`, path], repo.path)
  if (locked) {
    await git(['worktree', 'lock', path], repo.path)
  }
  await removeTree(path)
  return path
}

function createRemovalContext(repo: Repo): WorktreeIpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test context provides the members read by executeWorktreeRemoval.
  return {
    mainWindow: { isDestroyed: () => true },
    store: {
      getWorktreeMeta: () => undefined,
      removeWorktreeMeta: () => {},
      getAllWorktreeMeta: () => ({}),
      getRepos: () => [repo],
      getRepo: () => repo,
      getSettings: () => ({}),
      getProfileStorageDirectory: () => scratchDir
    },
    runtime: {
      acquireFileWatcherRemoval: async () => ({ finish: async () => {} }),
      closeFileWatchersForRemoval: async () => {},
      stopTerminalsForWorktree,
      clearOptimisticReconcileToken: () => {},
      publishWorktreeRemovalChange: () => {},
      releaseRemovedWorktreeHostSessions: () => {}
    },
    worktreeRemovalsInFlight: new Map(),
    options: {}
  } as unknown as WorktreeIpcContext
}

function meta(lastActivityAt: number): WorktreeMeta {
  return {
    ...WORKTREE_META_PERSISTED_DEFAULTS,
    displayName: 'checkout',
    comment: '',
    isUnread: false,
    sortOrder: 0,
    lastActivityAt
  }
}

async function scan(
  repo: Repo,
  getWorktreeMeta: (id: string) => WorktreeMeta | undefined = () => undefined
) {
  const store = partialRuntimeStore({
    getRepos: () => [repo],
    getRepo: () => repo,
    getWorktreeMeta
  })
  return (await scanWorkspaceCleanup(store, { includeAllWorkspaces: true })).candidates
}

class PtyRecordingRuntime extends OrcaRuntimeService {
  readonly stoppedWorktreeIds: string[] = []

  protected override async stopPtysForDestructiveWorktreeRemoval(
    worktreeId: string
  ): Promise<void> {
    this.stoppedWorktreeIds.push(worktreeId)
  }
}

function createRuntime(repos: Repo[]): PtyRecordingRuntime {
  return new PtyRecordingRuntime(
    partialRuntimeStore({
      getRepos: () => repos,
      getRepo: (id) => repos.find((repo) => repo.id === id),
      setWorktreeMeta: () => meta(0),
      removeWorktreeMeta: () => {},
      getProfileStorageDirectory: () => scratchDir
    })
  )
}

function removeRegistrationOnRuntime(runtime: PtyRecordingRuntime, repo: Repo, path: string) {
  return runtime.removeManagedWorktree(`id:${repo.id}::${path}`, {
    registrationOnly: true,
    hostId: 'local',
    waitForBackgroundRemoval: true
  })
}

function removeRegistration(repo: Repo, path: string) {
  return executeWorktreeRemoval(
    createRemovalContext(repo),
    { worktreeId: `${repo.id}::${path}`, registrationOnly: true },
    repo,
    repo.id,
    path,
    'local'
  )
}

beforeEach(async () => {
  stopTerminalsForWorktree.mockClear()
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-cleanup-missing-')))
  const recordsDir = join(scratchDir, 'records')
  await mkdir(recordsDir)
  await loadWorktreeRemovalRecords(recordsDir)
})

afterEach(async () => {
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await removeTree(scratchDir)
})

describe.skipIf(process.platform === 'win32')('workspace cleanup missing checkouts', () => {
  it('reports a deleted checkout as missing, never acts on it automatically, and unregisters only its registration', async () => {
    const repo = await createRepo()
    const missingPath = await addDeletedCheckout(repo, 'missing')
    const lockedPath = await addDeletedCheckout(repo, 'locked', true)

    const candidates = await scan(repo)
    const missing = candidates.find((candidate) => candidate.path === missingPath)!
    expect(missing.git.checkoutMissing).toBe(true)
    expect(missing.git.clean).toBeNull()
    expect(missing.blockers).toEqual([])
    const locked = candidates.find((candidate) => candidate.path === lockedPath)!
    expect(locked.git.checkoutMissing).toBeUndefined()
    expect(locked.blockers).toContain('git-status-error')

    for (const action of ['archive', 'delete'] as const) {
      const policy = {
        source: 'global' as const,
        inactiveActionSupported: true,
        rules: {
          ...getDefaultWorkspaceCleanupRules(),
          inactive: { enabled: true, afterDays: 1, action }
        }
      }
      expect(evaluateWorkspaceCleanup(missing, policy, Date.now())).toEqual({
        action: 'keep',
        cause: 'checkout-missing'
      })
    }

    await removeRegistration(repo, missingPath)
    expect(stopTerminalsForWorktree).toHaveBeenCalledWith(
      `${repo.id}::${missingPath}`,
      expect.anything()
    )
    const registered = (await listWorktreesStrict(repo.path)).map((row) => row.path)
    expect(registered).not.toContain(missingPath)
    expect(registered).toContain(lockedPath)
    // Merged into main, so an ordinary delete would have dropped it too.
    expect(await git(['branch', '--list', 'feature/missing'], repo.path)).toContain(
      'feature/missing'
    )
    await expect(removeRegistration(repo, lockedPath)).rejects.toThrow(/locked/i)
  })

  it('keeps a checkout whose directory came back before removal', async () => {
    const repo = await createRepo()
    const path = await addDeletedCheckout(repo, 'restored')
    await mkdir(path)
    await writeFile(join(path, 'work.txt'), 'keep\n')

    await expect(removeRegistration(repo, path)).rejects.toThrow(
      /is still missing, so it removed nothing/
    )
    expect(stopTerminalsForWorktree).not.toHaveBeenCalled()
    expect(await readFile(join(path, 'work.txt'), 'utf8')).toBe('keep\n')
    expect((await listWorktreesStrict(repo.path)).map((row) => row.path)).toContain(path)
  })

  it.skipIf(process.getuid?.() === 0)(
    'keeps an inaccessible checkout whose path mentions ENOENT registered until it is really gone',
    async () => {
      const repo = await createRepo()
      const parent = join(scratchDir, 'ENOENT')
      const path = join(parent, 'denied')
      const file = join(path, 'work.txt')
      await mkdir(parent)
      await git(['worktree', 'add', '-q', '-b', 'feature/denied', path], repo.path)
      await writeFile(file, 'keep\n')
      const runtime = createRuntime([repo])
      await chmod(parent, 0o000)
      try {
        await expect(lstat(path)).rejects.toMatchObject({ code: 'EACCES' })
        await expect(isWorktreePathMissing(path)).resolves.toBe(false)
        await expect(removeRegistration(repo, path)).rejects.toThrow(
          /is still missing, so it removed nothing/
        )
        await expect(removeRegistrationOnRuntime(runtime, repo, path)).rejects.toThrow(
          /is still missing, so it removed nothing/
        )
      } finally {
        await chmod(parent, 0o700)
      }
      expect(stopTerminalsForWorktree).not.toHaveBeenCalled()
      expect(runtime.stoppedWorktreeIds).toEqual([])
      expect(await readFile(file, 'utf8')).toBe('keep\n')
      expect((await listWorktreesStrict(repo.path)).map((row) => row.path)).toContain(path)
      await removeTree(path)
      await expect(isWorktreePathMissing(path)).resolves.toBe(true)
      await removeRegistration(repo, path)
      expect((await listWorktreesStrict(repo.path)).map((row) => row.path)).not.toContain(path)
      expect(await git(['branch', '--list', 'feature/denied'], repo.path)).toContain(
        'feature/denied'
      )
    }
  )

  it('lists a recently used deleted checkout as missing in the full list', async () => {
    const repo = await createRepo()
    const path = await addDeletedCheckout(repo, 'recent')

    const candidates = await scan(repo, (id) =>
      id === `${repo.id}::${path}` ? meta(Date.now()) : undefined
    )
    const recent = candidates.find((candidate) => candidate.path === path)!
    expect(recent.git.checkoutMissing).toBe(true)
    expect(recent.blockers).toEqual([])
  })

  it('keeps a deleted detached checkout registered on both removal routes', async () => {
    const repo = await createRepo()
    const path = join(scratchDir, 'detached')
    await git(['worktree', 'add', '-q', '--detach', path], repo.path)
    await removeTree(path)

    const detached = (await scan(repo)).find((candidate) => candidate.path === path)!
    expect(detached.git.checkoutMissing).toBeUndefined()
    await expect(removeRegistration(repo, path)).rejects.toThrow(REGISTRATION_ONLY_REMOVAL_REFUSAL)
    const runtime = createRuntime([repo])
    await expect(removeRegistrationOnRuntime(runtime, repo, path)).rejects.toThrow(
      REGISTRATION_ONLY_REMOVAL_REFUSAL
    )
    expect(stopTerminalsForWorktree).not.toHaveBeenCalled()
    expect(runtime.stoppedWorktreeIds).toEqual([])
    expect((await listWorktreesStrict(repo.path)).map((row) => row.path)).toContain(path)
  })

  it('refuses a registration-only removal of a folder workspace on both routes', async () => {
    const folder: Repo = {
      id: 'folder',
      path: join(scratchDir, 'folder'),
      displayName: 'folder',
      badgeColor: '',
      addedAt: 0,
      kind: 'folder'
    }
    const path = folder.path
    await mkdir(path)
    await writeFile(join(path, 'work.txt'), 'keep\n')

    await expect(
      executeWorktreeRemoval(
        createRemovalContext(folder),
        { worktreeId: `${folder.id}::${path}`, registrationOnly: true },
        folder,
        folder.id,
        path,
        'local'
      )
    ).rejects.toThrow(REGISTRATION_ONLY_REMOVAL_REFUSAL)
    await expect(
      removeRegistrationOnRuntime(createRuntime([folder]), folder, path)
    ).rejects.toThrow(REGISTRATION_ONLY_REMOVAL_REFUSAL)
    expect(await readFile(join(path, 'work.txt'), 'utf8')).toBe('keep\n')
  })

  it('unregisters through the runtime route the same way', async () => {
    const repo = await createRepo()
    const missingPath = await addDeletedCheckout(repo, 'missing')
    const restoredPath = await addDeletedCheckout(repo, 'restored')
    await mkdir(restoredPath)
    await writeFile(join(restoredPath, 'work.txt'), 'keep\n')
    const runtime = createRuntime([repo])
    const remove = (path: string) => removeRegistrationOnRuntime(runtime, repo, path)

    await remove(missingPath)
    expect(runtime.stoppedWorktreeIds).toEqual([`${repo.id}::${missingPath}`])
    expect((await listWorktreesStrict(repo.path)).map((row) => row.path)).not.toContain(missingPath)
    expect(await git(['branch', '--list', 'feature/missing'], repo.path)).toContain(
      'feature/missing'
    )

    await expect(remove(restoredPath)).rejects.toThrow(/is still missing, so it removed nothing/)
    expect(runtime.stoppedWorktreeIds).toHaveLength(1)
    expect((await listWorktreesStrict(repo.path)).map((row) => row.path)).toContain(restoredPath)
  })
})
