// Perf contracts for git-common watcher event delivery during target-scoped own-create settle:
// external sibling HEAD, packed-refs, logs/HEAD, status, commits, and polling-to-native resyncs
// must bypass own-create echo suppression without adding redundant catalog rescans.
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BroadcastableWindow } from '../../../host/full-window-broadcast-port'
import type * as WorktreeListReader from '../../../git/worktrees/catalog/worktree-list-reader'
import type { Repo } from '#shared/repository/repo-types'
import type { Store } from '../../../persistence/loading-store/store'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'

const { worktreeListRuns } = vi.hoisted(() => ({ worktreeListRuns: { count: 0 } }))

// Pass-through: counts the real `git worktree list` runs every catalog scan shares.
vi.mock('../../../git/worktrees/catalog/worktree-list-reader', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeListReader>()
  return {
    ...actual,
    readTranslatedWorktreeGraph: (
      ...args: Parameters<typeof actual.readTranslatedWorktreeGraph>
    ) => {
      worktreeListRuns.count += 1
      return actual.readTranslatedWorktreeGraph(...args)
    }
  }
})

import { addWorktree } from '../../../git/worktrees/creation/worktree-add'
import { clearSparseCheckoutStateCacheForRepo } from '../../../git/worktrees/sparse-checkout/worktree-sparse-checkout-cache'
import { listDetectedGitWorktrees } from '../../../workspaces/catalog/detected-worktree-scan-cache'
import { registerDetectedWorktreeScanInvalidation } from '../../../workspaces/catalog/register-detected-worktree-scan-invalidation'
import {
  extendOrcaWorktreeSettle,
  recordOrcaWorktreeFinalizedPreparation,
  runOrcaWorktreeMutation,
  WORKTREE_CREATE_MUTATION_MAX_HOLD_MS
} from '../../../workspaces/catalog/orca-worktree-mutation-echo'
import { runWorktreeChangeInvalidators } from '../../../workspaces/catalog/worktree-change-invalidators'
import { collectLocalWorktreeBaseChanges } from '../../../workspaces/watchers/base-directory/worktree-base-directory-change-collector'
import {
  scheduleWorktreeBaseNotification,
  type WorktreeBaseNotificationWatch
} from '../../../workspaces/watchers/base-directory/worktree-base-directory-notifications'
import { EMPTY_HEAD_IDENTITY_SCOPE } from '../../../workspaces/watchers/head-identity/worktree-head-identity-scope'
import {
  createWorktreeHeadIdentityRefreshState,
  disposeWorktreeHeadIdentityRefreshState,
  refreshWorktreeHeadIdentities
} from '../../../workspaces/watchers/head-identity/worktree-head-identity-refresh'
import { setWorktreeCatalogRemoteClientNotifier } from '../../../workspaces/catalog/watched-worktree-catalog-notification'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { _resetWorktreeCreatePreparationsForTests } from '../../../workspaces/creation/preparation/worktree-create-preparation'

const execFileAsync = promisify(execFile)
const realSetTimeout = globalThis.setTimeout
installRealWorkerThreadChildProcesses()
registerDetectedWorktreeScanInvalidation()

let scratchDir = ''
let repo: Repo

async function git(args: string[], cwd: string): Promise<void> {
  await execFileAsync('git', args, { cwd })
}

async function gitHeadOid(cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd })
  return stdout.trim()
}

beforeEach(async () => {
  setWorktreeCatalogRouteResolver(null)
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-create-git-common-')))
  const repoPath = join(scratchDir, 'repo')
  await mkdir(repoPath, { recursive: true })
  await git(['init', '-q', '-b', 'main'], repoPath)
  await git(['config', 'user.email', 'cascade@example.invalid'], repoPath)
  await git(['config', 'user.name', 'Cascade'], repoPath)
  await writeFile(join(repoPath, 'seed.txt'), 'seed\n')
  await git(['add', '-A'], repoPath)
  await git(['commit', '-qm', 'seed'], repoPath)
  repo = {
    id: 'create-git-common-watch-repo',
    path: repoPath,
    displayName: 'repo',
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'git'
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})

afterEach(async () => {
  await _resetWorktreeCreatePreparationsForTests()
  vi.useRealTimers()
  await removeTree(scratchDir)
})

const minimalStore = {
  getSettings: () => ({ workspaceDir: join(scratchDir, 'ws'), nestWorkspaces: false }),
  getRepos: () => [repo],
  getRepo: (id: string) => (id === repo.id ? repo : undefined)
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these listings read only optional store methods.
const store = minimalStore as unknown as Store & RuntimeStore

it('preserves concurrent HEAD, packed-refs, logs/HEAD, status, commit, and resync events on a git-common watch during own-create settle', async () => {
  const siblingPath = join(scratchDir, 'sibling')
  await git(['worktree', 'add', '-q', '-b', 'sibling', siblingPath], repo.path)
  const gitCommon = join(repo.path, '.git')
  const relists: Promise<void>[] = []
  const rendererLists: string[][] = []
  let latestWorktrees: { branch: string; isSparse?: boolean }[] = []
  const isSparseBranch = (branch: string): boolean =>
    latestWorktrees.find((worktree) => worktree.branch === branch)?.isSparse === true
  const wtAdminPath = (...parts: string[]): string => join(gitCommon, 'worktrees', ...parts)
  const headIdentityEvents: { head: string; branch: string | null }[] = []
  const gitStatusEvents: string[] = []
  const remoteHeadsPatched: string[] = []
  let runtimeActive = false

  const mainWindow: BroadcastableWindow = {
    isDestroyed: () => false,
    webContents: {
      id: 1,
      isDestroyed: () => false,
      send: (channel: string, payload?: unknown) => {
        if (channel === 'worktrees:changed') {
          relists.push(
            listDetectedGitWorktrees(store, repo).then(({ gitWorktrees }) => {
              latestWorktrees = gitWorktrees
              rendererLists.push(gitWorktrees.map((worktree) => worktree.branch))
            })
          )
        } else if (
          channel === 'worktrees:headIdentitiesChanged' &&
          typeof payload === 'object' &&
          payload !== null &&
          'identities' in payload &&
          Array.isArray(payload.identities)
        ) {
          for (const item of payload.identities) {
            if (
              typeof item === 'object' &&
              item !== null &&
              'head' in item &&
              typeof item.head === 'string' &&
              'branch' in item &&
              (typeof item.branch === 'string' || item.branch === null)
            ) {
              headIdentityEvents.push({ head: item.head, branch: item.branch })
            }
          }
        } else if (
          channel === 'worktrees:gitStatusMetadataChanged' &&
          typeof payload === 'object' &&
          payload !== null &&
          'repoId' in payload &&
          typeof payload.repoId === 'string'
        ) {
          gitStatusEvents.push(payload.repoId)
        }
      }
    }
  }
  const gitCommonWatch: WorktreeBaseNotificationWatch = {
    key: gitCommon,
    kind: 'git-common',
    path: gitCommon,
    repos: new Map([[repo.id, { repoId: repo.id, repoName: 'repo', nestWorkspaces: false }]]),
    mainWindow,
    notifyTimer: null,
    pendingStructureRepoIds: new Set(),
    pendingGitStatusRepoIds: new Set(),
    pendingHeadIdentityRepoIds: new Set(),
    pendingHeadMoveRepoIds: new Set(),
    pendingHeadIdentityScope: EMPTY_HEAD_IDENTITY_SCOPE,
    pendingGitStatusScope: EMPTY_HEAD_IDENTITY_SCOPE,
    headIdentityRefresh: createWorktreeHeadIdentityRefreshState(),
    isRuntimeEnvironmentActive: () => runtimeActive,
    disposed: false
  }
  const flushHeadRefresh = async (): Promise<void> => {
    for (let i = 0; i < 200; i += 1) {
      await new Promise<void>((resolve) => realSetTimeout(resolve, 10))
      if (
        !gitCommonWatch.headIdentityRefresh.inFlight &&
        !gitCommonWatch.headIdentityRefresh.queuedScope
      ) {
        return
      }
    }
    throw new Error('head identity refresh did not settle')
  }
  const settleWatch = async (ms = 300): Promise<void> => {
    await vi.advanceTimersByTimeAsync(ms)
    while (relists.length > 0) {
      await Promise.all(relists.splice(0))
    }
    await flushHeadRefresh()
    while (relists.length > 0) {
      await Promise.all(relists.splice(0))
    }
  }
  const emitGitCommon = (
    events: { type: 'create' | 'update' | 'delete'; path: string; resync?: boolean }[]
  ): void => {
    scheduleWorktreeBaseNotification(
      gitCommonWatch,
      collectLocalWorktreeBaseChanges(gitCommonWatch, events)
    )
  }
  const announceCreate = (): void => {
    extendOrcaWorktreeSettle(repo.id)
    runWorktreeChangeInvalidators(repo.id)
    mainWindow.webContents.send('worktrees:changed')
  }

  setWorktreeCatalogRemoteClientNotifier({
    workspaceChanges: {
      notifyWorktreeCatalogChangedForRemoteClients: () => {},
      notifyWorktreeHeadsPatchedForRemoteClients: (repoId) => {
        remoteHeadsPatched.push(repoId)
      },
      notifyGitStatusChangedForRemoteClients: () => {}
    },
    projects: { enrichMissingRepoGitRemoteIdentities: () => {} }
  })

  try {
    await refreshWorktreeHeadIdentities(gitCommonWatch, gitCommonWatch.headIdentityRefresh, false)
    await listDetectedGitWorktrees(store, repo)
    const before = worktreeListRuns.count

    // 1. Standard desktop + remote clients: external sibling HEAD + status during own-create settle.
    const announcedPath = join(scratchDir, 'announced-gc')
    await runOrcaWorktreeMutation(
      repo.id,
      async () => {
        const result = await addWorktree(repo.path, announcedPath, 'announced-gc', 'HEAD')
        emitGitCommon([
          { type: 'create', path: join(gitCommon, 'worktrees', 'announced-gc') },
          { type: 'create', path: join(gitCommon, 'worktrees', 'announced-gc', 'gitdir') },
          { type: 'create', path: join(gitCommon, 'worktrees', 'announced-gc', 'HEAD') }
        ])
        return result
      },
      { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths: [announcedPath] }
    )
    announceCreate()
    await settleWatch(100)
    expect(worktreeListRuns.count - before).toBe(1)

    await vi.advanceTimersByTimeAsync(1_000)
    const statusEventsBeforeBurst = gitStatusEvents.length
    await git(['checkout', '-qb', 'sibling-moved'], siblingPath)
    emitGitCommon([
      { type: 'delete', path: join(gitCommon, 'worktrees', 'announced-gc', 'locked') },
      { type: 'update', path: join(gitCommon, 'worktrees', 'sibling', 'HEAD') },
      { type: 'update', path: join(gitCommon, 'worktrees', 'sibling', 'index') }
    ])
    await settleWatch(300)
    expect(gitStatusEvents.length).toBeGreaterThan(statusEventsBeforeBurst)
    expect(headIdentityEvents.some((id) => id.branch === 'refs/heads/sibling-moved')).toBe(true)
    expect(remoteHeadsPatched).toContain(repo.id)
    expect(worktreeListRuns.count - before).toBe(1)
    const cachedAfterMove = await listDetectedGitWorktrees(store, repo)
    const moved = cachedAfterMove.gitWorktrees.find((w) => w.branch === 'refs/heads/sibling-moved')
    expect(moved).toBeDefined()
    expect(worktreeListRuns.count - before).toBe(1)

    // packed-refs and logs/HEAD updates during settle also deliver heads and notify remote clients.
    const remotePatchesBeforePacked = remoteHeadsPatched.length
    await git(['commit', '--allow-empty', '-qm', 'packed-commit'], siblingPath)
    await git(['pack-refs', '--all'], repo.path)
    const packedOid = await gitHeadOid(siblingPath)
    emitGitCommon([{ type: 'update', path: join(gitCommon, 'packed-refs') }])
    await settleWatch(300)
    expect(headIdentityEvents.some((id) => id.head === packedOid)).toBe(true)
    expect(remoteHeadsPatched.length).toBeGreaterThan(remotePatchesBeforePacked)

    await git(['commit', '--allow-empty', '-qm', 'logs-head-commit'], siblingPath)
    const logsHeadOid = await gitHeadOid(siblingPath)
    emitGitCommon([
      { type: 'update', path: join(gitCommon, 'worktrees', 'sibling', 'logs', 'HEAD') }
    ])
    await settleWatch(300)
    expect(headIdentityEvents.some((id) => id.head === logsHeadOid)).toBe(true)

    // Release remaining own-create echo after settle: suppressed without extra scan or broadcast.
    await settleWatch(4_000)
    expect(worktreeListRuns.count - before).toBe(1)
    expect(rendererLists).toHaveLength(1)

    // 2. Listing-required HEAD move (active runtime environment) promotes and lists immediately.
    runtimeActive = true
    const announcedRtPath = join(scratchDir, 'announced-rt')
    await runOrcaWorktreeMutation(
      repo.id,
      () => addWorktree(repo.path, announcedRtPath, 'announced-rt', 'HEAD'),
      { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths: [announcedRtPath] }
    )
    announceCreate()
    await settleWatch(100)
    const scansAfterRtCreate = worktreeListRuns.count

    await vi.advanceTimersByTimeAsync(500)
    await git(['checkout', '-qb', 'sibling-runtime'], siblingPath)
    emitGitCommon([
      { type: 'delete', path: join(gitCommon, 'worktrees', 'announced-rt', 'locked') },
      { type: 'update', path: join(gitCommon, 'worktrees', 'sibling', 'HEAD') }
    ])
    await settleWatch(300)
    expect(rendererLists.at(-1)).toContain('refs/heads/sibling-runtime')
    const scansAfterRtMove = worktreeListRuns.count
    expect(scansAfterRtMove).toBe(scansAfterRtCreate + 1)

    // Promoted listing cleared the held echo, so settle expiry triggers no duplicate scan.
    await settleWatch(4_000)
    expect(worktreeListRuns.count).toBe(scansAfterRtMove)

    // 3. Suppress-only flush emits a concurrent external commit instead of absorbing it into baseline.
    runtimeActive = false
    const announcedCommitPath = join(scratchDir, 'announced-commit')
    await runOrcaWorktreeMutation(
      repo.id,
      () => addWorktree(repo.path, announcedCommitPath, 'announced-commit', 'HEAD'),
      { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths: [announcedCommitPath] }
    )
    announceCreate()
    await settleWatch(100)
    const scansAfterCommitCreate = worktreeListRuns.count
    const listsAfterCommitCreate = rendererLists.length

    await vi.advanceTimersByTimeAsync(500)
    emitGitCommon([
      { type: 'update', path: join(gitCommon, 'worktrees') },
      { type: 'delete', path: join(gitCommon, 'worktrees', 'announced-commit', 'locked') }
    ])
    await git(['commit', '--allow-empty', '-qm', 'unannounced-commit'], siblingPath)
    const unannouncedOid = await gitHeadOid(siblingPath)
    await settleWatch(4_000)
    expect(headIdentityEvents.some((id) => id.head === unannouncedOid)).toBe(true)
    expect(worktreeListRuns.count).toBe(scansAfterCommitCreate)
    expect(rendererLists).toHaveLength(listsAfterCommitCreate)

    // 4. Polling-to-native resync root update bypasses own-create hold and flushes immediately.
    const announcedResyncPath = join(scratchDir, 'announced-resync')
    await runOrcaWorktreeMutation(
      repo.id,
      () => addWorktree(repo.path, announcedResyncPath, 'announced-resync', 'HEAD'),
      { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths: [announcedResyncPath] }
    )
    announceCreate()
    await settleWatch(100)
    const scansAfterResyncCreate = worktreeListRuns.count

    await vi.advanceTimersByTimeAsync(500)
    emitGitCommon([
      { type: 'delete', path: join(gitCommon, 'worktrees', 'announced-resync', 'locked') }
    ])
    emitGitCommon([{ type: 'update', path: join(gitCommon, 'worktrees'), resync: true }])
    await settleWatch(300)
    expect(worktreeListRuns.count).toBe(scansAfterResyncCreate + 1)

    // 5. Numeric-suffix admin entry stays held during settle and flushes at release (not suppressed).
    const announcedSuffixPath = join(scratchDir, 'announced-suffix')
    await runOrcaWorktreeMutation(
      repo.id,
      () => addWorktree(repo.path, announcedSuffixPath, 'announced-suffix', 'HEAD'),
      { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths: [announcedSuffixPath] }
    )
    announceCreate()
    await settleWatch(100)
    const scansAfterSuffixCreate = worktreeListRuns.count

    await vi.advanceTimersByTimeAsync(500)
    emitGitCommon([
      { type: 'delete', path: join(gitCommon, 'worktrees', 'announced-suffix', 'locked') }
    ])
    await settleWatch(300)
    const externalSuffixPath = join(scratchDir, 'announced-suffix1')
    await addWorktree(repo.path, externalSuffixPath, 'announced-suffix1', 'HEAD')
    emitGitCommon([
      { type: 'create', path: join(gitCommon, 'worktrees', 'announced-suffix1') },
      { type: 'create', path: join(gitCommon, 'worktrees', 'announced-suffix1', 'gitdir') }
    ])
    await settleWatch(300)
    expect(worktreeListRuns.count).toBe(scansAfterSuffixCreate)
    await settleWatch(4_000)
    expect(worktreeListRuns.count).toBe(scansAfterSuffixCreate + 1)
    expect(rendererLists.at(-1)).toContain('refs/heads/announced-suffix1')

    // 6. Active-create and pre-announce config.worktree stay held & suppressed; post-announce
    //    config.worktree create/update bypasses hold and updates isSparse immediately.
    const sparsePath = join(scratchDir, 'announced-sparse')
    const scansBeforeSparse = worktreeListRuns.count
    const listsBeforeSparse = rendererLists.length
    await runOrcaWorktreeMutation(
      repo.id,
      async () => {
        const result = await addWorktree(repo.path, sparsePath, 'announced-sparse', 'HEAD')
        emitGitCommon([
          { type: 'create', path: wtAdminPath('announced-sparse', 'config.worktree') }
        ])
        return result
      },
      { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths: [sparsePath] }
    )
    emitGitCommon([{ type: 'update', path: wtAdminPath('announced-sparse', 'config.worktree') }])
    await settleWatch(300)
    expect(worktreeListRuns.count).toBe(scansBeforeSparse)
    announceCreate()
    await settleWatch(100)
    expect(worktreeListRuns.count).toBe(scansBeforeSparse + 1)
    expect(rendererLists).toHaveLength(listsBeforeSparse + 1)
    expect(isSparseBranch('refs/heads/announced-sparse')).toBe(false)
    await settleWatch(4_000)
    expect(worktreeListRuns.count).toBe(scansBeforeSparse + 1)
    expect(rendererLists).toHaveLength(listsBeforeSparse + 1)

    const sparseEditPath = join(scratchDir, 'announced-sparse-edit')
    await runOrcaWorktreeMutation(
      repo.id,
      () => addWorktree(repo.path, sparseEditPath, 'announced-sparse-edit', 'HEAD'),
      { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths: [sparseEditPath] }
    )
    announceCreate()
    await settleWatch(100)
    const scansAfterSparseEditCreate = worktreeListRuns.count
    expect(isSparseBranch('refs/heads/announced-sparse-edit')).toBe(false)

    await vi.advanceTimersByTimeAsync(500)
    await git(['sparse-checkout', 'init', '--cone'], sparseEditPath)
    clearSparseCheckoutStateCacheForRepo(repo.path)
    emitGitCommon([
      { type: 'delete', path: wtAdminPath('announced-sparse-edit', 'locked') },
      { type: 'create', path: wtAdminPath('announced-sparse-edit', 'config.worktree') }
    ])
    await settleWatch(300)
    expect(worktreeListRuns.count).toBe(scansAfterSparseEditCreate + 1)
    expect(isSparseBranch('refs/heads/announced-sparse-edit')).toBe(true)

    await vi.advanceTimersByTimeAsync(300)
    await git(['sparse-checkout', 'disable'], sparseEditPath)
    clearSparseCheckoutStateCacheForRepo(repo.path)
    emitGitCommon([
      { type: 'update', path: wtAdminPath('announced-sparse-edit', 'config.worktree') }
    ])
    await settleWatch(300)
    expect(worktreeListRuns.count).toBe(scansAfterSparseEditCreate + 2)
    expect(isSparseBranch('refs/heads/announced-sparse-edit')).toBe(false)
    await settleWatch(4_000)
    expect(worktreeListRuns.count).toBe(scansAfterSparseEditCreate + 2)

    // 7. Under an active runtime environment, switching the newly created worktree to another
    //    existing branch during settle promotes and lists immediately with no duplicate scan.
    runtimeActive = true
    await git(['branch', 'existing-target'], repo.path)
    const rtSwitchPath = join(scratchDir, 'announced-rt-switch')
    await runOrcaWorktreeMutation(
      repo.id,
      () => addWorktree(repo.path, rtSwitchPath, 'announced-rt-switch', 'HEAD'),
      { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths: [rtSwitchPath] }
    )
    announceCreate()
    await settleWatch(100)
    const scansAfterRtSwitchCreate = worktreeListRuns.count

    await vi.advanceTimersByTimeAsync(500)
    await git(['checkout', '-q', 'existing-target'], rtSwitchPath)
    emitGitCommon([
      { type: 'delete', path: wtAdminPath('announced-rt-switch', 'locked') },
      { type: 'update', path: wtAdminPath('announced-rt-switch', 'HEAD') }
    ])
    await settleWatch(300)
    expect(rendererLists.at(-1)).toContain('refs/heads/existing-target')
    expect(worktreeListRuns.count).toBe(scansAfterRtSwitchCreate + 1)
    await settleWatch(4_000)
    expect(worktreeListRuns.count).toBe(scansAfterRtSwitchCreate + 1)

    // 8. Finalized prepared checkout obeys post-announce and cross-hold bypass while hidden rearm
    //    preparations (including HEAD under an active runtime environment) stay suppressed.
    const finalizedPrepId = `${process.pid}-22222222-2222-4222-8222-222222222222`
    const rearmPrepId = `${process.pid}-33333333-3333-4333-8333-333333333333`
    const prepStagingPath = join(scratchDir, finalizedPrepId)
    const finalizedPath = join(scratchDir, 'finalized-checkout')
    await runOrcaWorktreeMutation(
      repo.id,
      async () => {
        const result = await addWorktree(repo.path, prepStagingPath, 'prep-finalized', 'HEAD')
        await git(['worktree', 'move', prepStagingPath, finalizedPath], repo.path)
        recordOrcaWorktreeFinalizedPreparation(repo.id, prepStagingPath)
        emitGitCommon([
          { type: 'update', path: wtAdminPath(finalizedPrepId, 'gitdir') },
          { type: 'update', path: wtAdminPath(finalizedPrepId, 'HEAD') }
        ])
        return result
      },
      { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths: [finalizedPath] }
    )
    announceCreate()
    await settleWatch(100)
    const scansAfterPrepCreate = worktreeListRuns.count

    await vi.advanceTimersByTimeAsync(300)
    await git(['sparse-checkout', 'init', '--cone'], finalizedPath)
    clearSparseCheckoutStateCacheForRepo(repo.path)
    emitGitCommon([{ type: 'create', path: wtAdminPath(finalizedPrepId, 'config.worktree') }])
    await settleWatch(300)
    expect(worktreeListRuns.count).toBe(scansAfterPrepCreate + 1)
    expect(isSparseBranch('refs/heads/prep-finalized')).toBe(true)

    await git(['checkout', '-qb', 'prep-switched'], finalizedPath)
    emitGitCommon([
      { type: 'delete', path: wtAdminPath(finalizedPrepId, 'locked') },
      { type: 'update', path: wtAdminPath(finalizedPrepId, 'HEAD') }
    ])
    await settleWatch(300)
    expect(worktreeListRuns.count).toBe(scansAfterPrepCreate + 2)
    expect(rendererLists.at(-1)).toContain('refs/heads/prep-switched')
    await settleWatch(4_000)
    expect(worktreeListRuns.count).toBe(scansAfterPrepCreate + 2)

    const secondAfterPrepPath = join(scratchDir, 'second-after-prep')
    await runOrcaWorktreeMutation(
      repo.id,
      () => addWorktree(repo.path, secondAfterPrepPath, 'second-after-prep', 'HEAD'),
      { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths: [secondAfterPrepPath] }
    )
    announceCreate()
    await settleWatch(100)
    const scansAfterHold2Create = worktreeListRuns.count

    await vi.advanceTimersByTimeAsync(300)
    await git(['sparse-checkout', 'disable'], finalizedPath)
    clearSparseCheckoutStateCacheForRepo(repo.path)
    emitGitCommon([{ type: 'update', path: wtAdminPath(finalizedPrepId, 'config.worktree') }])
    await settleWatch(300)
    expect(worktreeListRuns.count).toBe(scansAfterHold2Create + 1)
    expect(isSparseBranch('refs/heads/prep-switched')).toBe(false)

    await git(['checkout', '-qb', 'prep-cross-hold'], finalizedPath)
    emitGitCommon([
      { type: 'delete', path: wtAdminPath('second-after-prep', 'locked') },
      { type: 'update', path: wtAdminPath(finalizedPrepId, 'HEAD') }
    ])
    await settleWatch(300)
    expect(worktreeListRuns.count).toBe(scansAfterHold2Create + 2)
    expect(rendererLists.at(-1)).toContain('refs/heads/prep-cross-hold')

    await git(['worktree', 'remove', '--force', finalizedPath], repo.path)
    emitGitCommon([{ type: 'delete', path: wtAdminPath(finalizedPrepId) }])
    await settleWatch(300)
    expect(worktreeListRuns.count).toBe(scansAfterHold2Create + 3)
    expect(rendererLists.at(-1)).not.toContain('refs/heads/prep-cross-hold')

    emitGitCommon([
      { type: 'create', path: wtAdminPath(rearmPrepId) },
      { type: 'create', path: wtAdminPath(rearmPrepId, 'HEAD') }
    ])
    await settleWatch(300)
    expect(worktreeListRuns.count).toBe(scansAfterHold2Create + 3)
    await settleWatch(4_000)
    expect(worktreeListRuns.count).toBe(scansAfterHold2Create + 3)
  } finally {
    clearTimeout(gitCommonWatch.notifyTimer ?? undefined)
    disposeWorktreeHeadIdentityRefreshState(gitCommonWatch.headIdentityRefresh)
    setWorktreeCatalogRemoteClientNotifier(null)
  }
})
