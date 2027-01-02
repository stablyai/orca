// Real Git: scanning, evaluating, and unregistering prunable worktrees whose directories were removed outside Orca.
import { execFile } from 'node:child_process'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import {
  getDefaultWorkspaceCleanupRules,
  type ResolvedWorkspaceCleanupPolicy
} from '#shared/workspace-cleanup/workspace-cleanup-policy'
import { evaluateWorkspaceCleanup } from '#shared/workspace-cleanup/workspace-cleanup-evaluation'
import { canQueueWorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { executeWorktreeRemoval } from '../../removal/execution/execute-worktree-removal'
import type { WorktreeIpcContext } from '../../../ipc/worktrees/worktree-ipc-context'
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
    getProjects: () => [],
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
      parts: {
        browser: { releaseRemovedWorktreeHostSessions: noop },
        commands: {
          acquireFileWatcherRemoval: () => Promise.resolve({ finish: () => resolved }),
          closeFileWatchersForRemoval: () => resolved
        },
        ptyHost: { getPtyLivenessVerdict: () => null },
        stops: { stopTerminalsForWorktree: () => Promise.resolve({ stopped: 0 }) },
        workspaces: { clearOptimisticReconcileToken: noop },
        workspaceRemoval: { publishWorktreeRemovalChange: noop }
      }
    },
    worktreeRemovalsInFlight: new Map(),
    options: {}
  } as unknown as WorktreeIpcContext
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-cleanup-prunable-')))
})
afterEach(async () => {
  vi.restoreAllMocks()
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

async function createMultiRepoWorkspaces(names: readonly string[]) {
  const [web, api] = ['web', 'api'].map((id) => ({
    ...makeRepo(join(scratchDir, id)),
    id,
    displayName: id
  }))
  await initRepo(web.path)
  await initRepo(api.path)
  const meta: Record<string, WorktreeMeta> = {}
  for (const name of names) {
    for (const repo of [web, api]) {
      await addWt(repo.path, join(scratchDir, name, repo.id), name)
    }
    meta[`web::${join(scratchDir, name, 'web')}`] = {
      taskFolderRoot: join(scratchDir, name),
      taskFolderMembers: [web, api].map((repo) => ({
        memberId: repo.id,
        displayName: repo.id,
        kind: 'git',
        repoId: repo.id,
        sourcePath: repo.path,
        checkoutPath: join(scratchDir, name, repo.id),
        relativePath: repo.id,
        branch: name
      })),
      projectId: 'project',
      displayName: name,
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    }
  }
  const store = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [web, api],
    getRepo: (id) => [web, api].find((repo) => repo.id === id),
    getRepoForHost: (id) => [web, api].find((repo) => repo.id === id),
    getWorktreeMeta: (id) => meta[id],
    getWorktreeMetaForHost: (id) => meta[id],
    getAllWorktreeMeta: () => meta,
    getSettings: () => ({}),
    getGitHubCache: () => ({ pr: {}, issue: {} })
  })
  return { web, api, store }
}

it('judges a multi-repo workspace by every repo and lists its companion only once the workspace is gone', async () => {
  const { web, api, store } = await createMultiRepoWorkspaces(['alpha', 'beta'])
  await addWt(api.path, join(scratchDir, 'api-own'), 'own')
  const alphaApi = join(scratchDir, 'alpha', 'api')
  await writeFile(join(alphaApi, '.gitignore'), '.env\n')
  await git(['add', '.gitignore'], alphaApi)
  await git(['commit', '-qm', 'local work'], alphaApi)
  await writeFile(join(alphaApi, '.env'), 'TOKEN=example\n')

  const scan = async () => {
    const listed = await scanWorkspaceCleanup(store, { includeAllWorkspaces: true })
    const worktreeIds = listed.candidates
      .filter((candidate) => !candidate.blockers.includes('main-worktree'))
      .map((candidate) => candidate.worktreeId)
    const { candidates } = await scanWorkspaceCleanup(store, { worktreeIds })
    return candidates
      .map(({ path, reasons, blockers, git: { atRiskLocalFiles } }) => [
        relative(scratchDir, path).replaceAll('\\', '/'),
        reasons.filter((reason) => reason !== 'inactive'),
        blockers.toSorted(),
        atRiskLocalFiles?.samplePaths
      ])
      .sort()
  }
  const own = ['api-own', ['unchanged'], [], []]
  const alpha = ['alpha/web', [], ['ignored-files', 'unpushed-commits'], ['api/.env']]
  expect(await scan()).toEqual([alpha, own, ['beta/web', ['unchanged'], [], []]])

  const betaApi = join(scratchDir, 'beta', 'api')
  await git(['worktree', 'lock', betaApi], api.path)
  expect(await scan()).toEqual([alpha, own, ['beta/web', ['unchanged'], ['locked-by-git'], []]])
  await git(['worktree', 'unlock', betaApi], api.path)

  await git(['worktree', 'remove', join(scratchDir, 'beta', 'web')], web.path)
  expect(await scan()).toEqual([alpha, own, ['beta/api', ['unchanged'], [], []]])
})

it('dates a multi-repo workspace by its most recently used checkout', async () => {
  const { api, store } = await createMultiRepoWorkspaces(['alpha'])
  const now = Date.now() + 40 * 24 * 60 * 60 * 1000
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const lastUse = async () => {
    const { candidates } = await scanWorkspaceCleanup(store, {
      worktreeIds: [`web::${join(scratchDir, 'alpha', 'web')}`],
      refreshActivity: true
    })
    return candidates.map(({ reasons, lastActivityAt, activityUnreadable }) => [
      reasons.includes('inactive'),
      lastActivityAt === now,
      activityUnreadable
    ])
  }
  expect(await lastUse()).toEqual([[true, false, undefined]])

  // Its project can be a plain folder by now; the checkout's cut-off reflog still counts.
  api.kind = 'folder'
  const reflog = join(api.path, '.git', 'worktrees', 'api', 'logs', 'HEAD')
  const savedReflog = await readFile(reflog, 'utf8')
  await writeFile(reflog, `${savedReflog}${'a'.repeat(40)} `)
  expect(await lastUse()).toEqual([[true, false, true]])
  await writeFile(reflog, savedReflog)

  await utimes(join(api.path, '.git', 'worktrees', 'api', 'HEAD'), now / 1000, now / 1000)
  expect(await lastUse()).toEqual([[false, true, undefined]])
})

it('keeps a companion checkout hidden while its workspace repo cannot be read', async () => {
  const { web, store } = await createMultiRepoWorkspaces(['alpha'])
  const scan = async () => {
    const listed = await scanWorkspaceCleanup(store, { includeAllWorkspaces: true })
    return listed.candidates
      .filter((candidate) => !candidate.blockers.includes('main-worktree'))
      .map(({ path }) => relative(scratchDir, path).replaceAll('\\', '/'))
  }
  const config = join(web.path, '.git', 'config')
  const savedConfig = await readFile(config, 'utf8')
  await writeFile(config, '[broken\n')
  expect(await scan()).toEqual([])

  // Git calls this one "not a git repository", which a listing reports as an empty repo.
  await writeFile(config, savedConfig)
  await unlink(join(web.path, '.git', 'HEAD'))
  expect(await scan()).toEqual([])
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

  // Renaming the contents away leaves the empty folder an unmounted drive leaves.
  it.each([
    { origin: 'created on', later: false },
    // Git for Windows records no device, so a filled parent counts as proof there.
    ...(process.platform === 'win32'
      ? []
      : [
          { origin: 'created on', later: true },
          { origin: 'moved to', later: true }
        ])
  ])(
    'keeps a worktree $origin an unmounted drive registered (another created there since: $later)',
    async ({ origin, later }) => {
      const repoPath = join(scratchDir, 'repo')
      await initRepo(repoPath)
      const mount = join(scratchDir, 'mount')
      const wt = join(mount, 'ws')
      await mkdir(mount)
      if (origin === 'created on') {
        await addWt(repoPath, wt, 'feat/away')
      } else {
        await addWt(repoPath, join(scratchDir, 'inside'), 'feat/away')
        await rename(join(scratchDir, 'inside'), wt)
        await git(['worktree', 'repair', wt], repoPath)
      }
      await writeFile(join(wt, 'seed.txt'), 'edited\n')
      const index = join(await git(['rev-parse', '--absolute-git-dir'], wt), 'index')
      if (origin === 'created on') {
        // The only entry's st_dev: a device this folder is not on.
        const bytes = await readFile(index)
        bytes.writeUInt32BE(0xabcdef, 28)
        await writeFile(index, bytes)
      }
      const indexBefore = await readFile(index)
      const registered = (await listWorktreesStrict(repoPath)).find(
        (row) => row.branch === 'refs/heads/feat/away'
      )!
      await rename(wt, join(scratchDir, 'unmounted'))
      if (later) {
        await addWt(repoPath, join(mount, 'later'), 'feat/later')
      }

      const repo = makeRepo(repoPath)
      const worktreeId = `${repo.id}::${registered.path}`
      const { candidates, scannedAt } = await scanWorkspaceCleanup(createScanStore(repo), {
        worktreeIds: [worktreeId]
      })
      const policy: ResolvedWorkspaceCleanupPolicy = {
        source: 'global',
        inactiveActionSupported: true,
        rules: {
          ...getDefaultWorkspaceCleanupRules(),
          inactive: { enabled: true, afterDays: 30, action: 'delete' }
        }
      }
      expect(evaluateWorkspaceCleanup(candidates[0], policy, scannedAt)).toEqual({
        action: 'keep',
        cause: 'git-unknown',
        reason: 'inactive'
      })
      // The scan can predate the unmount, so removal has to check too.
      expect(
        await executeWorktreeRemoval(
          createRemovalContext(repo),
          { worktreeId, force: false, requireMissingCheckout: true },
          repo,
          repo.id,
          registered.path,
          'local'
        )
      ).toEqual({ replacementCheckoutAtPath: true, replacementCheckoutUnconfirmed: true })

      await rename(join(scratchDir, 'unmounted'), wt)
      const indexAfter = await readFile(index)
      expect(indexAfter.length).toBe(indexBefore.length)
      expect(indexAfter.equals(indexBefore)).toBe(true)
      expect(await git(['status', '--short'], wt)).toBe('M seed.txt')
    }
  )

  // Git for Windows records no device, so an empty parent there stays unproven.
  it.skipIf(process.platform === 'win32')(
    'still cleans up a hand-deleted worktree that leaves its parent folder empty',
    async () => {
      const repo = makeRepo(join(scratchDir, 'repo'))
      await initRepo(repo.path)
      const wt = join(scratchDir, 'workspaces', 'only')
      await addWt(repo.path, wt, 'feat/only')
      await rmDir(wt)
      const { candidates } = await scanWorkspaceCleanup(createScanStore(repo), {
        worktreeIds: [`${repo.id}::${wt}`]
      })
      expect(candidates[0].git).toMatchObject({ missingCheckout: true, clean: true })
    }
  )
})
