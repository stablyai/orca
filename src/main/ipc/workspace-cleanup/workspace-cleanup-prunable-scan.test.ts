// Real Git: scanning, evaluating, and unregistering prunable worktrees whose directories were removed outside Orca.
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  getDefaultWorkspaceCleanupRules,
  type ResolvedWorkspaceCleanupPolicy
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { executeWorktreeRemoval } from '../worktrees/removal/execute-worktree-removal'
import type { WorktreeIpcContext } from '../worktrees/worktree-ipc-context'
import { scanWorkspaceCleanup } from './workspace-cleanup-scan'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

let scratchDir = ''
const restoreChmodPaths: string[] = []

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid'
    }
  })
  return stdout.trim()
}

async function initRepo(repoPath: string): Promise<string> {
  await mkdir(repoPath, { recursive: true })
  await git(['init', '-q', '-b', 'main'], repoPath)
  await git(['config', 'maintenance.auto', 'false'], repoPath)
  await writeFile(join(repoPath, 'seed.txt'), 'seed\n')
  await git(['add', '-A'], repoPath)
  await git(['commit', '-qm', 'seed'], repoPath)
  const head = await git(['rev-parse', 'HEAD'], repoPath)
  await git(['update-ref', 'refs/remotes/origin/main', head], repoPath)
  return head
}

function createScanStore(repo: Repo) {
  return partialRuntimeStore({
    getRepos: () => [repo],
    getRepo: (id) => (id === repo.id ? repo : undefined),
    getWorktreeMeta: () => undefined,
    getWorktreeMetaForHost: () => undefined,
    getAllWorktreeMeta: () => ({}),
    getSettings: () => ({}),
    getGitHubCache: () => ({ pr: {}, issue: {} })
  })
}

function createRemovalContext(repo: Repo): WorktreeIpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test context provides only the members read by executeWorktreeRemoval.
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
      acquireFileWatcherRemoval: () => Promise.resolve({ finish: () => Promise.resolve() }),
      closeFileWatchersForRemoval: () => Promise.resolve(),
      stopTerminalsForWorktree: () => Promise.resolve({ stopped: 0 }),
      clearOptimisticReconcileToken: () => {},
      publishWorktreeRemovalChange: () => {},
      releaseRemovedWorktreeHostSessions: () => {}
    },
    worktreeRemovalsInFlight: new Map(),
    options: {}
  } as unknown as WorktreeIpcContext
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-cleanup-prunable-')))
})

afterEach(async () => {
  await Promise.all(
    restoreChmodPaths
      .splice(0)
      .toReversed()
      .map((dir) => chmod(dir, 0o755).catch(() => {}))
  )
  await removeTree(scratchDir)
})

describe('workspace cleanup scan and guarded unregistration for missing prunable worktrees', () => {
  it('classifies absent unlocked prunable checkouts from repo.path while protecting locked, replaced, and unreadable paths', async () => {
    const repoPath = join(scratchDir, 'repo')
    await initRepo(repoPath)

    // 1) Squash-merged missing worktree: directory removed outside Orca, branch squash-merged into main.
    const mergedWt = join(scratchDir, 'wt-merged')
    await git(['worktree', 'add', '-q', mergedWt, '-b', 'feat/merged'], repoPath)
    await writeFile(join(mergedWt, 'merged.txt'), 'done\n')
    await git(['add', 'merged.txt'], mergedWt)
    await git(['commit', '-qm', 'merged work'], mergedWt)
    await git(['merge', '--squash', 'feat/merged'], repoPath)
    await git(['commit', '-qm', 'squash feat/merged'], repoPath)
    await git(
      ['update-ref', 'refs/remotes/origin/main', await git(['rev-parse', 'HEAD'], repoPath)],
      repoPath
    )
    await rm(mergedWt, { recursive: true, force: true })

    // 2) Unpushed missing worktree: directory removed outside Orca, branch has unpushed commit.
    const unpushedWt = join(scratchDir, 'wt-unpushed')
    await git(['worktree', 'add', '-q', unpushedWt, '-b', 'feat/unpushed'], repoPath)
    await writeFile(join(unpushedWt, 'unpushed.txt'), 'local commit\n')
    await git(['add', 'unpushed.txt'], unpushedWt)
    await git(['commit', '-qm', 'unpushed work'], unpushedWt)
    await rm(unpushedWt, { recursive: true, force: true })

    // 3) Locked missing worktree: must stay protected.
    const lockedWt = join(scratchDir, 'wt-locked')
    await git(
      ['worktree', 'add', '-q', '--lock', '--reason', 'keep-locked', lockedWt, '-b', 'feat/locked'],
      repoPath
    )
    await rm(lockedWt, { recursive: true, force: true })

    // 4) Replacement markerless directory inside a clean parent Git repo: must stay protected and never read parent status.
    const parentRepoPath = join(scratchDir, 'parent-repo')
    await initRepo(parentRepoPath)
    const replacedWt = join(parentRepoPath, 'wt-replaced')
    await git(['worktree', 'add', '-q', replacedWt, '-b', 'feat/replaced'], repoPath)
    await unlink(join(replacedWt, '.git'))
    await writeFile(join(replacedWt, 'user-file.txt'), 'keep me\n')

    // 5) EACCES unreadable parent directory (non-root POSIX only): must stay protected as git-status-error.
    const canTestEacces = process.platform !== 'win32' && process.getuid?.() !== 0
    const blockedParent = join(scratchDir, 'blocked-parent')
    const unreadableWt = join(blockedParent, 'wt-unreadable')
    if (canTestEacces) {
      await mkdir(blockedParent, { recursive: true })
      await git(['worktree', 'add', '-q', unreadableWt, '-b', 'feat/unreadable'], repoPath)
      await rm(unreadableWt, { recursive: true, force: true })
      await chmod(blockedParent, 0o000)
      restoreChmodPaths.push(blockedParent)
    }

    const repo: Repo = {
      id: 'repo-1',
      path: repoPath,
      displayName: 'Repo',
      badgeColor: '',
      addedAt: 0
    }
    const listedWorktrees = await listWorktreesStrict(repoPath)
    const idForPath = (targetPath: string): string => {
      const match = listedWorktrees.find((row) => areWorktreePathsEqual(row.path, targetPath))
      if (!match) {
        throw new Error(`Expected Git to list ${targetPath}`)
      }
      return `repo-1::${match.path}`
    }
    const targetIds = [
      idForPath(mergedWt),
      idForPath(unpushedWt),
      idForPath(lockedWt),
      idForPath(replacedWt),
      ...(canTestEacces ? [idForPath(unreadableWt)] : [])
    ]

    const scan = await scanWorkspaceCleanup(createScanStore(repo), { worktreeIds: targetIds })
    const candidateForPath = (targetPath: string) => {
      const match = scan.candidates.find((c) => areWorktreePathsEqual(c.path, targetPath))
      if (!match) {
        throw new Error(`Expected cleanup candidate for ${targetPath}`)
      }
      return match
    }

    const merged = candidateForPath(mergedWt)
    expect(merged.git.missingCheckout).toBe(true)
    expect(merged.git.clean).toBe(true)
    expect(merged.git.checkedAt).not.toBeNull()
    expect(merged.blockers).not.toContain('git-status-error')
    expect(merged.blockers).not.toContain('unpushed-commits')
    expect(merged.reasons).toContain('merged')

    const unpushed = candidateForPath(unpushedWt)
    expect(unpushed.git.missingCheckout).toBe(true)
    expect(unpushed.git.clean).toBe(true)
    expect(unpushed.blockers).toContain('unpushed-commits')
    expect(unpushed.blockers).not.toContain('git-status-error')
    expect(unpushed.reasons).not.toContain('merged')

    const locked = candidateForPath(lockedWt)
    expect(locked.git.missingCheckout).toBeUndefined()
    expect(locked.git.clean).toBeNull()
    expect(locked.blockers).toContain('git-status-error')

    const replaced = candidateForPath(replacedWt)
    expect(replaced.git.missingCheckout).toBeUndefined()
    expect(replaced.git.clean).toBeNull()
    expect(replaced.blockers).toContain('git-status-error')

    if (canTestEacces) {
      const unreadable = candidateForPath(unreadableWt)
      expect(unreadable.git.missingCheckout).toBeUndefined()
      expect(unreadable.git.clean).toBeNull()
      expect(unreadable.blockers).toContain('git-status-error')
    }

    // Automatic cleanup evaluation invariants on the real scanned candidates.
    const now = 1_800_000_000_000
    const mergedPolicy: ResolvedWorkspaceCleanupPolicy = {
      source: 'global',
      inactiveActionSupported: true,
      rules: {
        ...getDefaultWorkspaceCleanupRules(),
        merged: { enabled: true },
        inactive: { enabled: true, afterDays: 30, action: 'archive' }
      }
    }
    expect(evaluateWorkspaceCleanup(merged, mergedPolicy, now)).toEqual({
      action: 'delete',
      reason: 'merged'
    })
    expect(
      evaluateWorkspaceCleanup(
        { ...merged, blockers: [...merged.blockers, 'pinned'] },
        mergedPolicy,
        now
      )
    ).toEqual({ action: 'keep', cause: 'pinned' })
    expect(
      evaluateWorkspaceCleanup(
        { ...merged, blockers: [...merged.blockers, 'active-workspace'] },
        mergedPolicy,
        now
      )
    ).toEqual({ action: 'keep', cause: 'active-workspace', reason: 'merged' })
    expect(evaluateWorkspaceCleanup(unpushed, mergedPolicy, now)).toEqual({
      action: 'keep',
      cause: 'unpushed-commits',
      reason: 'inactive'
    })
    expect(evaluateWorkspaceCleanup(locked, mergedPolicy, now)).toEqual({
      action: 'keep',
      cause: 'git-unknown',
      reason: 'inactive'
    })
    expect(evaluateWorkspaceCleanup(replaced, mergedPolicy, now)).toEqual({
      action: 'keep',
      cause: 'git-unknown',
      reason: 'inactive'
    })
    // Archiving a missing checkout is impossible; inactive archive rule keeps instead of failing.
    const archiveOnlyPolicy: ResolvedWorkspaceCleanupPolicy = {
      source: 'global',
      inactiveActionSupported: true,
      rules: {
        ...getDefaultWorkspaceCleanupRules(),
        inactive: { enabled: true, afterDays: 30, action: 'archive' }
      }
    }
    expect(
      evaluateWorkspaceCleanup({ ...merged, reasons: ['inactive'] }, archiveOnlyPolicy, now)
    ).toEqual({
      action: 'keep',
      cause: 'archive-unavailable',
      reason: 'inactive'
    })
  })

  it('unregisters only the targeted absent worktree while retaining its branch and preserves repaired directories', async () => {
    const repoPath = join(scratchDir, 'repo')
    await initRepo(repoPath)

    const targetWt = join(scratchDir, 'wt-target')
    const siblingWt = join(scratchDir, 'wt-sibling')
    const repairedWt = join(scratchDir, 'wt-repaired')

    await git(['worktree', 'add', '-q', targetWt, '-b', 'feat/target'], repoPath)
    await writeFile(join(targetWt, 'target.txt'), 'commit on target\n')
    await git(['add', 'target.txt'], targetWt)
    await git(['commit', '-qm', 'target commit'], targetWt)
    const targetHead = await git(['rev-parse', 'HEAD'], targetWt)

    await git(['worktree', 'add', '-q', siblingWt, '-b', 'feat/sibling'], repoPath)
    await git(['worktree', 'add', '-q', repairedWt, '-b', 'feat/repaired'], repoPath)

    await rm(targetWt, { recursive: true, force: true })
    await rm(siblingWt, { recursive: true, force: true })

    const repo: Repo = {
      id: 'repo-1',
      path: repoPath,
      displayName: 'Repo',
      badgeColor: '',
      addedAt: 0
    }
    const context = createRemovalContext(repo)

    // 1) Guarded single-worktree unregistration removes only targetWt and retains its branch/commit.
    const result = await executeWorktreeRemoval(
      context,
      { worktreeId: `repo-1::${targetWt}`, force: false, requireMissingCheckout: true },
      repo,
      repo.id,
      targetWt,
      'local'
    )
    expect(result).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'feat/target', head: targetHead }
    })
    const remaining = await listWorktreesStrict(repoPath)
    expect(remaining.some((w) => areWorktreePathsEqual(w.path, targetWt))).toBe(false)
    // Sibling missing worktree stays registered (proves no repository-wide `git worktree prune`).
    expect(remaining.some((w) => areWorktreePathsEqual(w.path, siblingWt))).toBe(true)
    expect(await git(['rev-parse', 'refs/heads/feat/target'], repoPath)).toBe(targetHead)

    // 2) If a checkout exists / was repaired before removal runs with requireMissingCheckout, preserve it untouched.
    await writeFile(join(repairedWt, 'kept.txt'), 'repaired checkout\n')
    const keptResult = await executeWorktreeRemoval(
      context,
      { worktreeId: `repo-1::${repairedWt}`, force: true, requireMissingCheckout: true },
      repo,
      repo.id,
      repairedWt,
      'local'
    )
    expect(keptResult).toEqual({ replacementCheckoutAtPath: true })
    expect(await readFile(join(repairedWt, 'kept.txt'), 'utf8')).toBe('repaired checkout\n')
    expect(
      (await listWorktreesStrict(repoPath)).some((w) => areWorktreePathsEqual(w.path, repairedWt))
    ).toBe(true)

    // 3) Detached-HEAD commits on an absent worktree are preserved onto a branch rather than orphaned.
    const detachedWt = join(scratchDir, 'wt-detached')
    await git(['worktree', 'add', '-q', '--detach', detachedWt, 'main'], repoPath)
    await writeFile(join(detachedWt, 'detached.txt'), 'detached commit\n')
    await git(['add', 'detached.txt'], detachedWt)
    await git(['commit', '-qm', 'detached work'], detachedWt)
    const detachedHead = await git(['rev-parse', 'HEAD'], detachedWt)
    await rm(detachedWt, { recursive: true, force: true })

    const detachedResult = await executeWorktreeRemoval(
      context,
      { worktreeId: `repo-1::${detachedWt}`, force: false, requireMissingCheckout: true },
      repo,
      repo.id,
      detachedWt,
      'local'
    )
    expect(detachedResult.preservedBranch).toEqual({
      branchName: expect.stringMatching(/^detached-wt-detached-/),
      head: detachedHead,
      reason: 'detached-commits'
    })
    expect(
      await git(['rev-parse', `refs/heads/${detachedResult.preservedBranch!.branchName}`], repoPath)
    ).toBe(detachedHead)
    expect(
      (await listWorktreesStrict(repoPath)).some((w) => areWorktreePathsEqual(w.path, detachedWt))
    ).toBe(false)
  })
})
