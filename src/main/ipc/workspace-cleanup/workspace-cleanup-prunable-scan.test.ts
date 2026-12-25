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
import { canQueueWorkspaceCleanupCandidate } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { invalidateDetectedWorktreeScanCache } from '../worktrees/listing/detected-worktree-scan-cache'
import { executeWorktreeRemoval } from '../worktrees/removal/execute-worktree-removal'
import type { WorktreeIpcContext } from '../worktrees/worktree-ipc-context'
import { scanWorkspaceCleanup } from './workspace-cleanup-scan'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

let scratchDir = ''
const restoreChmodPaths: string[] = []

const git = async (args: string[], cwd: string) =>
  (
    await execFileAsync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
      { cwd }
    )
  ).stdout.trim()
const rmDir = (dir: string) => rm(dir, { recursive: true, force: true })
const addWt = (repoPath: string, wtPath: string, branch: string, ...flags: string[]) =>
  git(['worktree', 'add', '-q', ...flags, wtPath, '-b', branch], repoPath)
async function commitFile(cwd: string, file: string, content: string): Promise<string> {
  await writeFile(join(cwd, file), content)
  await git(['add', file], cwd)
  await git(['commit', '-qm', file], cwd)
  return git(['rev-parse', 'HEAD'], cwd)
}
async function initRepo(repoPath: string): Promise<string> {
  await mkdir(repoPath, { recursive: true })
  await git(['init', '-q', '-b', 'main'], repoPath)
  await git(['config', 'maintenance.auto', 'false'], repoPath)
  const head = await commitFile(repoPath, 'seed.txt', 'seed\n')
  await git(['update-ref', 'refs/remotes/origin/main', head], repoPath)
  return head
}
const makeRepo = (path: string): Repo => ({
  id: 'repo-1',
  path,
  displayName: 'Repo',
  badgeColor: '',
  addedAt: 0
})
const noop = () => {}
const resolved = Promise.resolve()
const createScanStore = (repo: Repo) =>
  partialRuntimeStore({
    getRepos: () => [repo],
    getRepo: (id) => (id === repo.id ? repo : undefined),
    getWorktreeMeta: () => undefined,
    getWorktreeMetaForHost: () => undefined,
    getAllWorktreeMeta: () => ({}),
    getSettings: () => ({}),
    getGitHubCache: () => ({ pr: {}, issue: {} })
  })
function createRemovalContext(repo: Repo): WorktreeIpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test context provides only the members read by executeWorktreeRemoval.
  return {
    mainWindow: { isDestroyed: () => true },
    store: {
      ...createScanStore(repo),
      removeWorktreeMeta: noop,
      getProfileStorageDirectory: () => scratchDir
    },
    runtime: {
      acquireFileWatcherRemoval: () => Promise.resolve({ finish: () => resolved }),
      closeFileWatchersForRemoval: () => resolved,
      stopTerminalsForWorktree: () => Promise.resolve({ stopped: 0 }),
      clearOptimisticReconcileToken: noop,
      publishWorktreeRemovalChange: noop,
      releaseRemovedWorktreeHostSessions: noop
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
      .map((dir) => chmod(dir, 0o755).catch(noop))
  )
  await removeTree(scratchDir)
})

it('keeps a clean locked checkout out of manual and automatic cleanup until unlocked', async () => {
  const repo = makeRepo(join(scratchDir, 'repo'))
  await initRepo(repo.path)
  const path = join(scratchDir, 'topic')
  await addWt(repo.path, path, 'topic')
  const store = createScanStore(repo)
  const topic = (await listWorktreesStrict(repo.path)).find(
    (wt) => wt.branch === 'refs/heads/topic'
  )!
  const policy: ResolvedWorkspaceCleanupPolicy = {
    source: 'global',
    inactiveActionSupported: true,
    rules: {
      ...getDefaultWorkspaceCleanupRules(),
      inactive: { enabled: true, afterDays: 30, action: 'delete' }
    }
  }
  const scan = async (command: 'lock' | 'unlock') => {
    await git(['worktree', command, path], repo.path)
    invalidateDetectedWorktreeScanCache(repo.id)
    const { candidates, scannedAt } = await scanWorkspaceCleanup(store, {
      worktreeIds: [`${repo.id}::${topic.path}`]
    })
    const [candidate] = candidates
    expect(candidate.git.clean).toBe(true)
    return [
      canQueueWorkspaceCleanupCandidate(candidate),
      evaluateWorkspaceCleanup(candidate, policy, scannedAt)
    ]
  }
  expect(await scan('lock')).toEqual([
    false,
    { action: 'keep', cause: 'locked-by-git', reason: 'inactive' }
  ])
  expect(await scan('unlock')).toEqual([true, { action: 'delete', reason: 'inactive' }])
})

it('keeps a missing checkout deletable by hand when only a died worktree add locks it', async () => {
  const repo = makeRepo(join(scratchDir, 'repo'))
  await initRepo(repo.path)
  const path = join(scratchDir, 'died')
  await addWt(repo.path, path, 'died', '--lock', '--reason', 'initializing')
  const died = (await listWorktreesStrict(repo.path)).find((wt) => wt.branch === 'refs/heads/died')!
  const scan = async () => {
    const { candidates } = await scanWorkspaceCleanup(createScanStore(repo), {
      worktreeIds: [`${repo.id}::${died.path}`]
    })
    return [candidates[0].blockers, canQueueWorkspaceCleanupCandidate(candidates[0])]
  }
  expect(await scan()).toEqual([['locked-by-git'], false])
  await rmDir(path)
  expect(await scan()).toEqual([['git-status-error'], true])
})

describe('workspace cleanup scan and guarded unregistration for missing prunable worktrees', () => {
  it('classifies absent unlocked prunable checkouts from repo.path while protecting locked, replaced, and unreadable paths', async () => {
    const repoPath = join(scratchDir, 'repo')
    await initRepo(repoPath)

    const mergedWt = join(scratchDir, 'wt-merged')
    await addWt(repoPath, mergedWt, 'feat/merged')
    await commitFile(mergedWt, 'merged.txt', 'done\n')
    await git(['merge', '--squash', 'feat/merged'], repoPath)
    await git(['commit', '-qm', 'squash feat/merged'], repoPath)
    const mainHead = await git(['rev-parse', 'HEAD'], repoPath)
    await git(['update-ref', 'refs/remotes/origin/main', mainHead], repoPath)
    await rmDir(mergedWt)

    const unpushedWt = join(scratchDir, 'wt-unpushed')
    await addWt(repoPath, unpushedWt, 'feat/unpushed')
    await commitFile(unpushedWt, 'unpushed.txt', 'local commit\n')
    await rmDir(unpushedWt)

    const lockedWt = join(scratchDir, 'wt-locked')
    await addWt(repoPath, lockedWt, 'feat/locked', '--lock', '--reason', 'keep-locked')
    await rmDir(lockedWt)

    // Replacement markerless directory inside a clean parent Git repo must never inherit parent status.
    const parentRepoPath = join(scratchDir, 'parent-repo')
    await initRepo(parentRepoPath)
    const replacedWt = join(parentRepoPath, 'wt-replaced')
    await addWt(repoPath, replacedWt, 'feat/replaced')
    await unlink(join(replacedWt, '.git'))
    await writeFile(join(replacedWt, 'user-file.txt'), 'keep me\n')

    const canTestEacces = process.platform !== 'win32' && process.getuid?.() !== 0
    const blockedParent = join(scratchDir, 'blocked-parent')
    const unreadableWt = join(blockedParent, 'wt-unreadable')
    if (canTestEacces) {
      await mkdir(blockedParent, { recursive: true })
      await addWt(repoPath, unreadableWt, 'feat/unreadable')
      await rmDir(unreadableWt)
      await chmod(blockedParent, 0o000)
      restoreChmodPaths.push(blockedParent)
    }

    const repo = makeRepo(repoPath)
    const listedWorktrees = await listWorktreesStrict(repoPath)
    const idForPath = (p: string): string =>
      `repo-1::${listedWorktrees.find((row) => areWorktreePathsEqual(row.path, p))!.path}`
    const paths = [
      mergedWt,
      unpushedWt,
      lockedWt,
      replacedWt,
      ...(canTestEacces ? [unreadableWt] : [])
    ]
    const scan = await scanWorkspaceCleanup(createScanStore(repo), {
      worktreeIds: paths.map(idForPath)
    })
    const candidateForPath = (p: string) =>
      scan.candidates.find((c) => areWorktreePathsEqual(c.path, p))!

    const merged = candidateForPath(mergedWt)
    expect(merged.git).toMatchObject({ missingCheckout: true, clean: true })
    expect(merged.git.checkedAt).not.toBeNull()
    expect(merged.blockers.includes('git-status-error')).toBe(false)
    expect(merged.blockers.includes('unpushed-commits')).toBe(false)
    expect(merged.reasons).toContain('merged')

    const unpushed = candidateForPath(unpushedWt)
    expect(unpushed.git).toMatchObject({ missingCheckout: true, clean: true })
    expect(unpushed.blockers).toContain('unpushed-commits')
    expect(unpushed.blockers).not.toContain('git-status-error')
    expect(unpushed.reasons).not.toContain('merged')

    const locked = candidateForPath(lockedWt)
    const replaced = candidateForPath(replacedWt)
    for (const c of [
      locked,
      replaced,
      ...(canTestEacces ? [candidateForPath(unreadableWt)] : [])
    ]) {
      expect([c.git.missingCheckout, c.git.clean]).toEqual([undefined, null])
      expect(c.blockers).toContain('git-status-error')
    }

    const now = 1_800_000_000_000
    const inactiveArchive = { enabled: true, afterDays: 30, action: 'archive' as const }
    const mergedPolicy: ResolvedWorkspaceCleanupPolicy = {
      source: 'global',
      inactiveActionSupported: true,
      rules: {
        ...getDefaultWorkspaceCleanupRules(),
        merged: { enabled: true },
        inactive: inactiveArchive
      }
    }
    const evalMerged = (c: typeof merged) => evaluateWorkspaceCleanup(c, mergedPolicy, now)
    expect(
      [
        merged,
        { ...merged, blockers: [...merged.blockers, 'pinned' as const] },
        { ...merged, blockers: [...merged.blockers, 'active-workspace' as const] },
        unpushed,
        locked,
        replaced
      ].map(evalMerged)
    ).toEqual([
      { action: 'delete', reason: 'merged' },
      { action: 'keep', cause: 'pinned' },
      { action: 'keep', cause: 'active-workspace', reason: 'merged' },
      { action: 'keep', cause: 'unpushed-commits', reason: 'inactive' },
      { action: 'keep', cause: 'locked-by-git', reason: 'inactive' },
      { action: 'keep', cause: 'git-unknown', reason: 'inactive' }
    ])
    expect(
      evaluateWorkspaceCleanup(
        { ...merged, reasons: ['inactive'] },
        {
          ...mergedPolicy,
          rules: { ...getDefaultWorkspaceCleanupRules(), inactive: inactiveArchive }
        },
        now
      )
    ).toEqual({ action: 'keep', cause: 'archive-unavailable', reason: 'inactive' })
  })

  it('unregisters only the targeted absent worktree while retaining its branch and preserves repaired directories', async () => {
    const repoPath = join(scratchDir, 'repo')
    await initRepo(repoPath)

    const [targetWt, siblingWt, repairedWt] = ['wt-target', 'wt-sibling', 'wt-repaired'].map((n) =>
      join(scratchDir, n)
    )
    await addWt(repoPath, targetWt, 'feat/target')
    const targetHead = await commitFile(targetWt, 'target.txt', 'commit on target\n')
    await addWt(repoPath, siblingWt, 'feat/sibling')
    await addWt(repoPath, repairedWt, 'feat/repaired')
    await rmDir(targetWt)
    await rmDir(siblingWt)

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
    const isRegistered = async (wtPath: string) =>
      (await listWorktreesStrict(repoPath)).some((w) => areWorktreePathsEqual(w.path, wtPath))

    expect(await removeMissing(targetWt)).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'feat/target', head: targetHead }
    })
    expect(await isRegistered(targetWt)).toBe(false)
    expect(await isRegistered(siblingWt)).toBe(true)
    expect(await git(['rev-parse', 'refs/heads/feat/target'], repoPath)).toBe(targetHead)

    // Registered or unregistered existing directory must stay untouched when requireMissingCheckout is set.
    await writeFile(join(repairedWt, 'kept.txt'), 'repaired\n')
    expect(await removeMissing(repairedWt, true)).toEqual({ replacementCheckoutAtPath: true })
    expect(await readFile(join(repairedWt, 'kept.txt'), 'utf8')).toBe('repaired\n')
    expect(await isRegistered(repairedWt)).toBe(true)

    const restored = join(scratchDir, 'wt-restored')
    await mkdir(restored, { recursive: true })
    await writeFile(join(restored, 'backup.txt'), 'backup\n')
    expect(await removeMissing(restored, true)).toEqual({ replacementCheckoutAtPath: true })
    expect(await readFile(join(restored, 'backup.txt'), 'utf8')).toBe('backup\n')

    // Detached-HEAD commits on an absent worktree are parked onto a branch before disposal.
    const detachedWt = join(scratchDir, 'wt-detached')
    await git(['worktree', 'add', '-q', '--detach', detachedWt, 'main'], repoPath)
    const detachedHead = await commitFile(detachedWt, 'detached.txt', 'detached\n')
    await rmDir(detachedWt)

    const { preservedBranch } = await removeMissing(detachedWt)
    expect(preservedBranch).toEqual({
      branchName: expect.stringMatching(/^detached-wt-detached-/),
      head: detachedHead,
      reason: 'detached-commits'
    })
    expect(await git(['rev-parse', `refs/heads/${preservedBranch!.branchName}`], repoPath)).toBe(
      detachedHead
    )
    expect(await isRegistered(detachedWt)).toBe(false)
  })
})
