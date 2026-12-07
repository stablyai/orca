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

async function commitFile(
  cwd: string,
  file: string,
  content: string,
  msg: string
): Promise<string> {
  await writeFile(join(cwd, file), content)
  await git(['add', file], cwd)
  await git(['commit', '-qm', msg], cwd)
  return git(['rev-parse', 'HEAD'], cwd)
}

async function initRepo(repoPath: string): Promise<string> {
  await mkdir(repoPath, { recursive: true })
  await git(['init', '-q', '-b', 'main'], repoPath)
  await git(['config', 'maintenance.auto', 'false'], repoPath)
  const head = await commitFile(repoPath, 'seed.txt', 'seed\n', 'seed')
  await git(['update-ref', 'refs/remotes/origin/main', head], repoPath)
  return head
}

function makeRepo(repoPath: string): Repo {
  return { id: 'repo-1', path: repoPath, displayName: 'Repo', badgeColor: '', addedAt: 0 }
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

    const mergedWt = join(scratchDir, 'wt-merged')
    await git(['worktree', 'add', '-q', mergedWt, '-b', 'feat/merged'], repoPath)
    await commitFile(mergedWt, 'merged.txt', 'done\n', 'merged work')
    await git(['merge', '--squash', 'feat/merged'], repoPath)
    await git(['commit', '-qm', 'squash feat/merged'], repoPath)
    await git(
      ['update-ref', 'refs/remotes/origin/main', await git(['rev-parse', 'HEAD'], repoPath)],
      repoPath
    )
    await rm(mergedWt, { recursive: true, force: true })

    const unpushedWt = join(scratchDir, 'wt-unpushed')
    await git(['worktree', 'add', '-q', unpushedWt, '-b', 'feat/unpushed'], repoPath)
    await commitFile(unpushedWt, 'unpushed.txt', 'local commit\n', 'unpushed work')
    await rm(unpushedWt, { recursive: true, force: true })

    const lockedWt = join(scratchDir, 'wt-locked')
    await git(
      ['worktree', 'add', '-q', '--lock', '--reason', 'keep-locked', lockedWt, '-b', 'feat/locked'],
      repoPath
    )
    await rm(lockedWt, { recursive: true, force: true })

    // Replacement markerless directory inside a clean parent Git repo must never inherit parent status.
    const parentRepoPath = join(scratchDir, 'parent-repo')
    await initRepo(parentRepoPath)
    const replacedWt = join(parentRepoPath, 'wt-replaced')
    await git(['worktree', 'add', '-q', replacedWt, '-b', 'feat/replaced'], repoPath)
    await unlink(join(replacedWt, '.git'))
    await writeFile(join(replacedWt, 'user-file.txt'), 'keep me\n')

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

    const repo = makeRepo(repoPath)
    const listedWorktrees = await listWorktreesStrict(repoPath)
    const idForPath = (p: string): string =>
      `repo-1::${listedWorktrees.find((row) => areWorktreePathsEqual(row.path, p))!.path}`
    const scan = await scanWorkspaceCleanup(createScanStore(repo), {
      worktreeIds: [
        mergedWt,
        unpushedWt,
        lockedWt,
        replacedWt,
        ...(canTestEacces ? [unreadableWt] : [])
      ].map(idForPath)
    })
    const candidateForPath = (p: string) =>
      scan.candidates.find((c) => areWorktreePathsEqual(c.path, p))!

    const merged = candidateForPath(mergedWt)
    expect(merged.git).toMatchObject({ missingCheckout: true, clean: true })
    expect(merged.git.checkedAt).not.toBeNull()
    expect(merged.blockers).not.toContain('git-status-error')
    expect(merged.blockers).not.toContain('unpushed-commits')
    expect(merged.reasons).toContain('merged')

    const unpushed = candidateForPath(unpushedWt)
    expect(unpushed.git).toMatchObject({ missingCheckout: true, clean: true })
    expect(unpushed.blockers).toContain('unpushed-commits')
    expect(unpushed.blockers).not.toContain('git-status-error')
    expect(unpushed.reasons).not.toContain('merged')

    const locked = candidateForPath(lockedWt)
    const replaced = candidateForPath(replacedWt)
    for (const protectedCandidate of [
      locked,
      replaced,
      ...(canTestEacces ? [candidateForPath(unreadableWt)] : [])
    ]) {
      expect(protectedCandidate.git.missingCheckout).toBeUndefined()
      expect(protectedCandidate.git.clean).toBeNull()
      expect(protectedCandidate.blockers).toContain('git-status-error')
    }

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
    const archiveOnlyPolicy: ResolvedWorkspaceCleanupPolicy = {
      ...mergedPolicy,
      rules: {
        ...getDefaultWorkspaceCleanupRules(),
        inactive: { enabled: true, afterDays: 30, action: 'archive' }
      }
    }
    expect(
      evaluateWorkspaceCleanup({ ...merged, reasons: ['inactive'] }, archiveOnlyPolicy, now)
    ).toEqual({ action: 'keep', cause: 'archive-unavailable', reason: 'inactive' })
  })

  it('unregisters only the targeted absent worktree while retaining its branch and preserves repaired directories', async () => {
    const repoPath = join(scratchDir, 'repo')
    await initRepo(repoPath)

    const targetWt = join(scratchDir, 'wt-target')
    const siblingWt = join(scratchDir, 'wt-sibling')
    const repairedWt = join(scratchDir, 'wt-repaired')
    await git(['worktree', 'add', '-q', targetWt, '-b', 'feat/target'], repoPath)
    const targetHead = await commitFile(
      targetWt,
      'target.txt',
      'commit on target\n',
      'target commit'
    )
    await git(['worktree', 'add', '-q', siblingWt, '-b', 'feat/sibling'], repoPath)
    await git(['worktree', 'add', '-q', repairedWt, '-b', 'feat/repaired'], repoPath)
    await rm(targetWt, { recursive: true, force: true })
    await rm(siblingWt, { recursive: true, force: true })

    const repo = makeRepo(repoPath)
    const context = createRemovalContext(repo)
    const removeMissing = (wtPath: string, force = false) =>
      executeWorktreeRemoval(
        context,
        { worktreeId: `repo-1::${wtPath}`, force, requireMissingCheckout: true },
        repo,
        repo.id,
        wtPath,
        'local'
      )

    expect(await removeMissing(targetWt)).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'feat/target', head: targetHead }
    })
    const remaining = await listWorktreesStrict(repoPath)
    expect(remaining.some((w) => areWorktreePathsEqual(w.path, targetWt))).toBe(false)
    expect(remaining.some((w) => areWorktreePathsEqual(w.path, siblingWt))).toBe(true)
    expect(await git(['rev-parse', 'refs/heads/feat/target'], repoPath)).toBe(targetHead)

    // Registered or unregistered existing directory must stay untouched when requireMissingCheckout is set.
    await writeFile(join(repairedWt, 'kept.txt'), 'repaired checkout\n')
    expect(await removeMissing(repairedWt, true)).toEqual({ replacementCheckoutAtPath: true })
    expect(await readFile(join(repairedWt, 'kept.txt'), 'utf8')).toBe('repaired checkout\n')
    expect(
      (await listWorktreesStrict(repoPath)).some((w) => areWorktreePathsEqual(w.path, repairedWt))
    ).toBe(true)

    const restoredUnregistered = join(scratchDir, 'wt-restored-unregistered')
    await mkdir(restoredUnregistered, { recursive: true })
    await writeFile(join(restoredUnregistered, 'backup.txt'), 'restored backup\n')
    expect(await removeMissing(restoredUnregistered, true)).toEqual({
      replacementCheckoutAtPath: true
    })
    expect(await readFile(join(restoredUnregistered, 'backup.txt'), 'utf8')).toBe(
      'restored backup\n'
    )

    // Detached-HEAD commits on an absent worktree are parked onto a branch before disposal.
    const detachedWt = join(scratchDir, 'wt-detached')
    await git(['worktree', 'add', '-q', '--detach', detachedWt, 'main'], repoPath)
    const detachedHead = await commitFile(
      detachedWt,
      'detached.txt',
      'detached commit\n',
      'detached'
    )
    await rm(detachedWt, { recursive: true, force: true })

    const detachedResult = await removeMissing(detachedWt)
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
