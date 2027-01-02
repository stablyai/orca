// Perf contracts from the internal desktop-catalog storm report, following #55593's shared catalog
// owner and #56368: an Orca create's trailing watcher echoes (the .git watcher mid-add and at add
// end, then the base marker poller a poll later) collapse into one `git worktree list`, plus one for
// the create's own immediate notice; a prepared burst's rearm joins that release; workspace-cleanup
// listings share the sidebar's owner instead of running their own.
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
import { listDetectedGitWorktrees } from '../../../workspaces/catalog/detected-worktree-scan-cache'
import { registerDetectedWorktreeScanInvalidation } from '../../../workspaces/catalog/register-detected-worktree-scan-invalidation'
import {
  extendOrcaWorktreeSettle,
  holdsWatchedWorktreeStructure,
  isWatchedWorktreeStructureExternalToCreate,
  runOrcaWorktreeMutation,
  WORKTREE_CREATE_MUTATION_MAX_HOLD_MS,
  WORKTREE_REMOVE_MUTATION_MAX_HOLD_MS
} from '../../../workspaces/catalog/orca-worktree-mutation-echo'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
import {
  finishAcceptedWorktreeRemoval,
  loadWorktreeRemovalRecords
} from '../../../workspaces/removal/worktree-background-removal'
import {
  projectPendingWorktreeRemovals,
  snapshotPendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-listing'
import { removeRegisteredLocalWorktree } from '../../../workspaces/removal/execution/remove-registered-local-worktree'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { WorkspaceChangeNotices } from '../../../runtime/workspaces/catalog/workspace-change-notices'
import { runWorktreeChangeInvalidators } from '../../../workspaces/catalog/worktree-change-invalidators'
import { collectLocalWorktreeBaseChanges } from '../../../workspaces/watchers/base-directory/worktree-base-directory-change-collector'
import {
  classifyWorktreeBaseChange,
  type WorktreeBaseWatchTarget
} from '../../../workspaces/watchers/base-directory/worktree-base-directory-event-filter'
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
import { isLocalWorktreeMetadataPruneDue } from '../../../workspaces/catalog/local-worktree-metadata-prune-gate'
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
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-create-cascade-')))
  const repoPath = join(scratchDir, 'repo')
  await mkdir(repoPath, { recursive: true })
  await git(['init', '-q', '-b', 'main'], repoPath)
  await git(['config', 'user.email', 'cascade@example.invalid'], repoPath)
  await git(['config', 'user.name', 'Cascade'], repoPath)
  await writeFile(join(repoPath, 'seed.txt'), 'seed\n')
  await git(['add', '-A'], repoPath)
  await git(['commit', '-qm', 'seed'], repoPath)
  repo = {
    id: 'create-cascade-repo',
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
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  vi.useRealTimers()
  await removeTree(scratchDir)
})

const minimalStore = {
  // Preparations live under the scratch directory, never the user's workspace root.
  getSettings: () => ({ workspaceDir: join(scratchDir, 'ws'), nestWorkspaces: false }),
  getRepos: () => [repo],
  getRepo: (id: string) => (id === repo.id ? repo : undefined)
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these listings read only optional store methods.
const store = minimalStore as unknown as Store & RuntimeStore

function createBaseWatch(
  path: string,
  repos: WorktreeBaseWatchTarget['repos'],
  mainWindow: BroadcastableWindow
): WorktreeBaseNotificationWatch {
  return {
    key: path,
    kind: 'base',
    path,
    repos,
    mainWindow,
    notifyTimer: null,
    pendingStructureRepoIds: new Set(),
    pendingGitStatusRepoIds: new Set(),
    pendingHeadIdentityRepoIds: new Set(),
    pendingHeadMoveRepoIds: new Set(),
    pendingHeadIdentityScope: EMPTY_HEAD_IDENTITY_SCOPE,
    pendingGitStatusScope: EMPTY_HEAD_IDENTITY_SCOPE,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: base-kind watches never refresh head identities.
    headIdentityRefresh: undefined as never,
    isRuntimeEnvironmentActive: () => false,
    disposed: false
  }
}

function rendererHarness() {
  const relists: Promise<void>[] = []
  // Branches in each listing the renderer fetched after a catalog change notice.
  const rendererLists: string[][] = []
  const rendererWindow: BroadcastableWindow = {
    isDestroyed: () => false,
    webContents: {
      id: 1,
      isDestroyed: () => false,
      send: (channel: string) => {
        if (channel === 'worktrees:changed') {
          relists.push(
            listDetectedGitWorktrees(store, repo).then(({ gitWorktrees }) => {
              rendererLists.push(gitWorktrees.map((worktree) => worktree.branch))
            })
          )
        }
      }
    }
  }
  const watch = (path: string): WorktreeBaseNotificationWatch =>
    createBaseWatch(
      path,
      new Map([[repo.id, { repoId: repo.id, repoName: 'repo', nestWorkspaces: false }]]),
      rendererWindow
    )
  const settle = async (ms = 300): Promise<void> => {
    await vi.advanceTimersByTimeAsync(ms)
    while (relists.length > 0) {
      await Promise.all(relists.splice(0))
    }
  }
  const watches = new Map<string, WorktreeBaseNotificationWatch>()
  const notice = (path: string): void => {
    const target = watches.get(path) ?? watch(path)
    watches.set(path, target)
    scheduleWorktreeBaseNotification(target, { structureRepoIds: [repo.id] })
  }
  const emitCollected = (
    path: string,
    target: WorktreeBaseWatchTarget,
    events: { type: 'create' | 'update' | 'delete'; path: string }[]
  ): void => {
    const notificationWatch = watches.get(path) ?? watch(path)
    watches.set(path, notificationWatch)
    scheduleWorktreeBaseNotification(
      notificationWatch,
      collectLocalWorktreeBaseChanges(target, events)
    )
  }
  // An immediate full catalog notice, as a folder create or a rename sends.
  const notifyChangedNow = (): void => {
    runWorktreeChangeInvalidators(repo.id)
    rendererWindow.webContents.send('worktrees:changed')
  }
  const sendWorktreesChanged = (): void => {
    rendererWindow.webContents.send('worktrees:changed')
  }
  // Desktop and runtime creates send their full notice at once and keep the repo settling for the rearm.
  const notifyCreated = (): void => {
    extendOrcaWorktreeSettle(repo.id)
    notifyChangedNow()
  }
  return {
    gitCommon: join(repo.path, '.git'),
    notice,
    emitCollected,
    notifyChangedNow,
    sendWorktreesChanged,
    notifyCreated,
    settle,
    rendererLists
  }
}

it('lists once per Orca create while watcher echoes of the add arrive', async () => {
  const { gitCommon, notice, settle, rendererLists } = rendererHarness()
  await listDetectedGitWorktrees(store, repo)
  const before = worktreeListRuns.count

  let finishCheckout!: () => void
  const checkout = new Promise<void>((resolve) => {
    finishCheckout = resolve
  })
  let added!: () => void
  const addDone = new Promise<void>((resolve) => {
    added = resolve
  })
  const create = runOrcaWorktreeMutation(repo.id, async () => {
    const result = await addWorktree(repo.path, join(scratchDir, 'feature'), 'feature', 'HEAD')
    added()
    // A large checkout keeps the add running past the watcher debounce.
    await checkout
    return result
  })
  await addDone
  // The admin entry appeared mid-add.
  notice(gitCommon)
  await settle()
  finishCheckout()
  await create
  // The add released its `locked` marker as it finished.
  notice(gitCommon)
  await settle()
  await vi.advanceTimersByTimeAsync(1_500)
  // The base marker poller finds the new checkout's `.git` a poll later.
  notice(scratchDir)
  await settle(5_000)

  // The renderer still hears of the change and lists the new checkout.
  expect(rendererLists.at(-1)).toContain('refs/heads/feature')
  expect(worktreeListRuns.count - before).toBe(1)
})

it('delivers an external add that lands among the echoes of an Orca create', async () => {
  const { gitCommon, notice, settle, rendererLists } = rendererHarness()
  await listDetectedGitWorktrees(store, repo)
  await runOrcaWorktreeMutation(repo.id, () =>
    addWorktree(repo.path, join(scratchDir, 'feature'), 'feature', 'HEAD')
  )
  notice(gitCommon)
  await settle()
  await vi.advanceTimersByTimeAsync(2_000)
  // A paired client lists just before the external add, so rows cached past the release lack the add.
  await listDetectedGitWorktrees(store, repo)
  await git(['worktree', 'add', '-q', '-b', 'external', join(scratchDir, 'external')], repo.path)
  notice(gitCommon)
  await settle(5_000)

  expect(rendererLists.at(-1)).toEqual(
    expect.arrayContaining(['refs/heads/feature', 'refs/heads/external'])
  )
})

it('projects accepted background removal without rescanning Git and holds mid-remove watcher echoes', async () => {
  await git(['worktree', 'add', '-q', '-b', 'removable', join(scratchDir, 'removable')], repo.path)
  const recordsDir = join(scratchDir, 'removal-records')
  await mkdir(recordsDir, { recursive: true })
  await loadWorktreeRemovalRecords(recordsDir)

  const { gitCommon, notice, sendWorktreesChanged, settle, rendererLists } = rendererHarness()
  const initialScan = await listDetectedGitWorktrees(store, repo)
  // Use Git's listed worktree path so worktreeId matches across POSIX and Windows slash spellings.
  const listedWorktree = initialScan.gitWorktrees.find(
    (row) => row.branch === 'refs/heads/removable'
  )
  if (!listedWorktree) {
    throw new Error('Expected removable worktree in initial listing')
  }
  const worktreePath = listedWorktree.path
  const worktreeId = `${repo.id}::${worktreePath}`
  let enteredGateFinish!: () => void
  const gateFinishEntered = new Promise<void>((resolve) => {
    enteredGateFinish = resolve
  })
  let releaseGateFinish!: () => void
  const gateFinishRelease = new Promise<void>((resolve) => {
    releaseGateFinish = resolve
  })

  // Exercise real production publishWorktreeRemovalChange + notifyWorktreesChanged with a minimal desktop sink.
  const removalPublisher = new WorkspaceChangeNotices({
    getNotifier: () => null,
    emitClientEvent: () => {},
    getRepos: () => [],
    repoScans: { invalidate: () => {}, peekListing: () => undefined, pruneUnregistered: () => {} },
    invalidateWorktreeListing: () => {},
    automationsChanged: () => {},
    projectsChanged: () => {}
  })
  removalPublisher.setDesktopSink({
    reposChanged: () => {},
    worktreesChanged: (changedRepoId, _renamed, options) => {
      if (options?.invalidateGitScans !== false) {
        runWorktreeChangeInvalidators(changedRepoId)
      }
      sendWorktreesChanged()
    },
    workspaceMetadataSet: () => {},
    workspaceCleanupRunFinished: () => {},
    codexHistorySizeChanged: () => {}
  })

  let acceptanceCheck: Promise<void> | undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test context supplies only members read by removeRegisteredLocalWorktree.
  const context = {
    store: {
      ...minimalStore,
      getWorktreeMeta: () => undefined,
      removeWorktreeMeta: () => {},
      getAllWorktreeMeta: () => ({}),
      getProfileStorageDirectory: () => scratchDir
    },
    runtime: {
      parts: {
        browser: { releaseRemovedWorktreeHostSessions: () => {} },
        commands: {
          acquireFileWatcherRemoval: async () => ({
            finish: async () => {
              enteredGateFinish()
              await gateFinishRelease
            }
          }),
          closeFileWatchersForRemoval: async () => {}
        },
        ptyHost: { getPtyLivenessVerdict: () => null },
        stops: { stopTerminalsForWorktree: async () => ({ stopped: 0 }) },
        workspaces: { clearOptimisticReconcileToken: () => {} },
        workspaceRemoval: {
          publishWorktreeRemovalChange: (changedRepoId: string) => {
            const scansBeforePublish = worktreeListRuns.count
            removalPublisher.publishWorktreeRemovalChange(changedRepoId)
            if (!acceptanceCheck) {
              // Runs synchronously on acceptance before Git removal starts; must hit cache with removing marker.
              const pendingAtAcceptance = snapshotPendingWorktreeRemovals()
              acceptanceCheck = listDetectedGitWorktrees(store, repo).then(({ gitWorktrees }) => {
                const projected = projectPendingWorktreeRemovals(
                  gitWorktrees.map((row) => ({ ...row, id: `${repo.id}::${row.path}` })),
                  (row) => row.id,
                  true,
                  pendingAtAcceptance
                )
                expect(projected.find((row) => row.id === worktreeId)).toMatchObject({
                  removing: true,
                  removalRecorded: true
                })
                expect(worktreeListRuns.count).toBe(scansBeforePublish)
              })
            }
          }
        }
      }
    },
    options: {}
  } as unknown as WorktreeIpcContext

  const accepted = await removeRegisteredLocalWorktree({
    context,
    args: { worktreeId, force: true },
    repo,
    repoId: repo.id,
    registeredWorktree: listedWorktree,
    removalHostId: 'local',
    removedMeta: undefined,
    localWorktreeGitOptions: {},
    hasLocalWorktreeGitOptions: false,
    deleteBranch: true,
    assertShown: async () => {}
  })
  expect(acceptanceCheck).toBeDefined()
  await acceptanceCheck
  await settle()

  // Wait until Git has deleted the checkout and paused inside finishBody (while the mutation hold is active).
  await gateFinishEntered
  // Snapshot after removeWorktree so native Windows removal's own internal listings are excluded.
  const beforeWatcherEcho = worktreeListRuns.count
  notice(gitCommon)
  await settle(30_000)
  expect(worktreeListRuns.count - beforeWatcherEcho).toBe(0)

  releaseGateFinish()
  await finishAcceptedWorktreeRemoval(accepted, worktreeId, 'local')
  await settle(5_000)

  expect(rendererLists.at(-1)).not.toContain('refs/heads/removable')
  expect(worktreeListRuns.count - beforeWatcherEcho).toBe(1)
})

it('holds mid-create watcher echoes past 13s on a slow large-repo add and lists once when it finishes', async () => {
  const { gitCommon, notice, settle, rendererLists } = rendererHarness()
  await listDetectedGitWorktrees(store, repo)
  const before = worktreeListRuns.count

  let finishCheckout!: () => void
  const checkout = new Promise<void>((resolve) => {
    finishCheckout = resolve
  })
  let added!: () => void
  const addDone = new Promise<void>((resolve) => {
    added = resolve
  })
  const create = runOrcaWorktreeMutation(
    repo.id,
    async () => {
      const result = await addWorktree(
        repo.path,
        join(scratchDir, 'slow-feature'),
        'slow-feature',
        'HEAD'
      )
      added()
      await checkout
      return result
    },
    { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS }
  )
  await addDone

  // Simulate a 24s large-repo worktree add emitting watcher notices past the 13s short burst cap.
  await vi.advanceTimersByTimeAsync(14_000)
  notice(gitCommon)
  await settle()
  await vi.advanceTimersByTimeAsync(3_000)
  notice(gitCommon)
  await settle()
  await vi.advanceTimersByTimeAsync(3_000)
  notice(gitCommon)
  await settle()
  expect(worktreeListRuns.count - before).toBe(0)

  finishCheckout()
  await create
  notice(gitCommon)
  await settle()
  await vi.advanceTimersByTimeAsync(1_500)
  notice(scratchDir)
  await settle(5_000)

  expect(rendererLists.at(-1)).toContain('refs/heads/slow-feature')
  expect(worktreeListRuns.count - before).toBe(1)
})

it('caps back-to-back extended mutations so a continuous burst cannot mute watcher notices indefinitely', async () => {
  const burstRepoId = 'extended-burst-cap-repo'
  for (let i = 0; i < 8; i += 1) {
    await runOrcaWorktreeMutation(
      burstRepoId,
      async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      },
      { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS }
    )
    await vi.advanceTimersByTimeAsync(1_500)
  }
  expect(holdsWatchedWorktreeStructure(burstRepoId)).toBe(true)

  for (let i = 0; i < 20; i += 1) {
    await runOrcaWorktreeMutation(
      burstRepoId,
      async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      },
      { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS }
    )
    await vi.advanceTimersByTimeAsync(1_500)
  }
  expect(holdsWatchedWorktreeStructure(burstRepoId)).toBe(false)

  // Let the settled hold expire and evict its entry cleanly before the next test.
  await vi.advanceTimersByTimeAsync(5_000)
  expect(holdsWatchedWorktreeStructure(burstRepoId)).toBe(false)
})

it('flushes an external add during a slow target-scoped create while holding own echoes and rearm', async () => {
  const { gitCommon, emitCollected, notifyCreated, settle, rendererLists } = rendererHarness()
  await listDetectedGitWorktrees(store, repo)
  const before = worktreeListRuns.count
  const slowPath = join(scratchDir, 'slow-feature')
  const gitCommonTarget: WorktreeBaseWatchTarget = {
    key: gitCommon,
    kind: 'git-common',
    path: gitCommon,
    repos: new Map([[repo.id, { repoId: repo.id, repoName: 'repo', nestWorkspaces: false }]])
  }

  let finishCheckout!: () => void
  const checkout = new Promise<void>((resolve) => {
    finishCheckout = resolve
  })
  let added!: () => void
  const addDone = new Promise<void>((resolve) => {
    added = resolve
  })
  const create = runOrcaWorktreeMutation(
    repo.id,
    async () => {
      const result = await addWorktree(repo.path, slowPath, 'slow-feature', 'HEAD')
      added()
      await checkout
      return result
    },
    { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths: [slowPath] }
  )
  await addDone

  await vi.advanceTimersByTimeAsync(14_000)
  emitCollected(gitCommon, gitCommonTarget, [
    { type: 'update', path: join(gitCommon, 'worktrees') },
    { type: 'create', path: join(gitCommon, 'worktrees', 'slow-feature') },
    { type: 'create', path: join(gitCommon, 'worktrees', 'slow-feature', 'gitdir') }
  ])
  await settle()
  await vi.advanceTimersByTimeAsync(6_000)
  expect(worktreeListRuns.count - before).toBe(0)

  await git(['worktree', 'add', '-q', '-b', 'external', join(scratchDir, 'external')], repo.path)
  emitCollected(gitCommon, gitCommonTarget, [
    { type: 'update', path: join(gitCommon, 'worktrees') },
    { type: 'create', path: join(gitCommon, 'worktrees', 'external') }
  ])
  await settle()
  expect(worktreeListRuns.count - before).toBe(1)
  expect(rendererLists.at(-1)).toContain('refs/heads/external')

  await vi.advanceTimersByTimeAsync(5_000)
  emitCollected(gitCommon, gitCommonTarget, [
    { type: 'delete', path: join(gitCommon, 'worktrees', 'slow-feature', 'locked') }
  ])
  await settle(3_000)
  expect(worktreeListRuns.count - before).toBe(1)

  finishCheckout()
  await create
  await vi.advanceTimersByTimeAsync(2_000)
  notifyCreated()
  await settle(100)
  expect(worktreeListRuns.count - before).toBe(2)
  expect(rendererLists.at(-1)).toEqual(
    expect.arrayContaining(['refs/heads/slow-feature', 'refs/heads/external'])
  )

  const prepId = `${process.pid}-11111111-1111-4111-8111-111111111111`
  emitCollected(gitCommon, gitCommonTarget, [
    { type: 'create', path: join(gitCommon, 'worktrees', prepId) }
  ])
  // Past the initial 3s settle, inside the extended settle: own rearm stays held, external bypasses.
  await settle(1_500)
  expect(worktreeListRuns.count - before).toBe(2)
  expect(holdsWatchedWorktreeStructure(repo.id, Date.now(), { hasExternalStructure: true })).toBe(
    false
  )
  await settle(3_000)
  expect(holdsWatchedWorktreeStructure(repo.id)).toBe(false)
  expect(worktreeListRuns.count - before).toBe(2)
})

it('suppresses late target-attributed create echoes after an announced create and flushes external deletes immediately', async () => {
  const { gitCommon, emitCollected, notifyCreated, settle, rendererLists } = rendererHarness()
  await listDetectedGitWorktrees(store, repo)
  const before = worktreeListRuns.count
  const announcedPath = join(scratchDir, 'announced-feature')
  const gitCommonTarget: WorktreeBaseWatchTarget = {
    key: gitCommon,
    kind: 'git-common',
    path: gitCommon,
    repos: new Map([[repo.id, { repoId: repo.id, repoName: 'repo', nestWorkspaces: false }]])
  }
  const baseTarget: WorktreeBaseWatchTarget = {
    key: scratchDir,
    kind: 'base',
    path: scratchDir,
    repos: new Map([[repo.id, { repoId: repo.id, repoName: 'repo', nestWorkspaces: false }]])
  }

  await runOrcaWorktreeMutation(
    repo.id,
    async () => {
      const result = await addWorktree(repo.path, announcedPath, 'announced-feature', 'HEAD')
      emitCollected(gitCommon, gitCommonTarget, [
        { type: 'update', path: join(gitCommon, 'worktrees') },
        { type: 'create', path: join(gitCommon, 'worktrees', 'announced-feature') },
        { type: 'create', path: join(gitCommon, 'worktrees', 'announced-feature', 'gitdir') }
      ])
      return result
    },
    { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths: [announcedPath] }
  )
  notifyCreated()
  await settle(100)
  expect(worktreeListRuns.count - before).toBe(1)
  expect(rendererLists).toHaveLength(1)
  expect(rendererLists.at(-1)).toContain('refs/heads/announced-feature')
  expect(isLocalWorktreeMetadataPruneDue(repo.id)).toBe(false)

  // Late own echoes arrive on both watches during extended settle, including a split container update.
  await vi.advanceTimersByTimeAsync(1_200)
  emitCollected(scratchDir, baseTarget, [{ type: 'create', path: join(announcedPath, '.git') }])
  await vi.advanceTimersByTimeAsync(150)
  emitCollected(gitCommon, gitCommonTarget, [
    { type: 'delete', path: join(gitCommon, 'worktrees', 'announced-feature', 'locked') }
  ])
  emitCollected(gitCommon, gitCommonTarget, [
    { type: 'update', path: join(gitCommon, 'worktrees') }
  ])
  await settle(4_000)

  // Neither watch re-invalidates or broadcasts a duplicate notice, and cache reads stay warm.
  expect(worktreeListRuns.count - before).toBe(1)
  expect(rendererLists).toHaveLength(1)
  await listDetectedGitWorktrees(store, repo)
  expect(worktreeListRuns.count - before).toBe(1)

  // External deletion of the new checkout during settle must bypass suppression and flush at once.
  const ephemeralPath = join(scratchDir, 'ephemeral')
  await runOrcaWorktreeMutation(
    repo.id,
    () => addWorktree(repo.path, ephemeralPath, 'ephemeral', 'HEAD'),
    { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths: [ephemeralPath] }
  )
  notifyCreated()
  await settle(100)
  expect(rendererLists.at(-1)).toContain('refs/heads/ephemeral')

  await vi.advanceTimersByTimeAsync(500)
  await git(['worktree', 'remove', '--force', ephemeralPath], repo.path)
  emitCollected(scratchDir, baseTarget, [{ type: 'delete', path: ephemeralPath }])
  await settle(300)
  expect(rendererLists.at(-1)).not.toContain('refs/heads/ephemeral')
})

it('preserves concurrent HEAD, packed-refs, logs/HEAD, status, commit, and resync events on a git-common watch during own-create settle', async () => {
  const siblingPath = join(scratchDir, 'sibling')
  await git(['worktree', 'add', '-q', '-b', 'sibling', siblingPath], repo.path)
  const gitCommon = join(repo.path, '.git')
  const relists: Promise<void>[] = []
  const rendererLists: string[][] = []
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
    await git(['checkout', '-qb', 'sibling-moved'], siblingPath)
    emitGitCommon([
      { type: 'delete', path: join(gitCommon, 'worktrees', 'announced-gc', 'locked') },
      { type: 'update', path: join(gitCommon, 'worktrees', 'sibling', 'HEAD') },
      { type: 'update', path: join(gitCommon, 'worktrees', 'sibling', 'index') }
    ])
    await settleWatch(300)
    expect(gitStatusEvents).toContain(repo.id)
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
  } finally {
    clearTimeout(gitCommonWatch.notifyTimer ?? undefined)
    disposeWorktreeHeadIdentityRefreshState(gitCommonWatch.headIdentityRefresh)
    setWorktreeCatalogRemoteClientNotifier(null)
  }
})

it('keeps overlapping removal settle repo-wide, isolates shared watches, and cleans failed creates', async () => {
  const [repoA, repoB, failedRepo] = ['overlap-repo-a', 'overlap-repo-b', 'failed-create-repo']
  const sent: string[] = []
  const sharedWatch = createBaseWatch(
    '/ws',
    new Map([
      [repoA, { repoId: repoA, repoName: 'alpha', nestWorkspaces: true }],
      [repoB, { repoId: repoB, repoName: 'beta', nestWorkspaces: true }]
    ]),
    {
      isDestroyed: () => false,
      webContents: {
        id: 1,
        isDestroyed: () => false,
        send: (channel: string, ...args: unknown[]) => {
          const payload = args[0]
          if (
            channel === 'worktrees:changed' &&
            typeof payload === 'object' &&
            payload !== null &&
            'repoId' in payload &&
            typeof payload.repoId === 'string'
          ) {
            sent.push(payload.repoId)
          }
        }
      }
    }
  )

  let finishCreate!: () => void
  const create = runOrcaWorktreeMutation(
    repoA,
    () =>
      new Promise<void>((resolve) => {
        finishCreate = resolve
      }),
    { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths: ['/ws/alpha/slow-a'] }
  )

  scheduleWorktreeBaseNotification(
    sharedWatch,
    collectLocalWorktreeBaseChanges(sharedWatch, [
      { type: 'create', path: '/ws/alpha/slow-a/.git' },
      { type: 'create', path: '/ws/beta/ext-b/.git' }
    ])
  )
  await vi.advanceTimersByTimeAsync(300)
  expect(sent).toEqual([repoB])

  await runOrcaWorktreeMutation(repoA, async () => {}, {
    maxHoldMs: WORKTREE_REMOVE_MUTATION_MAX_HOLD_MS
  })
  scheduleWorktreeBaseNotification(
    sharedWatch,
    collectLocalWorktreeBaseChanges(sharedWatch, [{ type: 'create', path: '/ws/alpha/ext-a/.git' }])
  )
  await vi.advanceTimersByTimeAsync(2_500)
  expect(sent).toEqual([repoB])
  await vi.advanceTimersByTimeAsync(750)
  expect(sent).toEqual([repoB, repoA])

  finishCreate()
  await create
  await vi.advanceTimersByTimeAsync(4_000)
  expect(holdsWatchedWorktreeStructure(repoA)).toBe(false)

  await expect(
    runOrcaWorktreeMutation(
      failedRepo,
      async () => {
        throw new Error('add failed')
      },
      { maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS, targetPaths: ['/ws/failed/wt'] }
    )
  ).rejects.toThrow('add failed')
  expect(holdsWatchedWorktreeStructure(failedRepo)).toBe(true)
  await vi.advanceTimersByTimeAsync(3_500)
  expect(holdsWatchedWorktreeStructure(failedRepo)).toBe(false)
})

it('attributes cross-platform paths, collision suffixes, root paths, and primary HEAD accurately', async () => {
  const targetOf = (
    kind: WorktreeBaseWatchTarget['kind'],
    path: string
  ): WorktreeBaseWatchTarget => ({
    key: path,
    kind,
    path,
    repos: new Map([['r', { repoId: 'r', repoName: 'repo', nestWorkspaces: false }]])
  })
  expect(
    classifyWorktreeBaseChange(targetOf('base', '/ws'), { type: 'create', path: '/ws/feat/.git' })
      .structureAttribution
  ).toEqual({ kind: 'worktree-path', path: '/ws/feat' })
  expect(
    classifyWorktreeBaseChange(targetOf('base', 'C:\\ws'), {
      type: 'create',
      path: 'C:\\ws\\feat\\.git'
    }).structureAttribution
  ).toEqual({ kind: 'worktree-path', path: 'C:\\ws\\feat' })
  expect(
    classifyWorktreeBaseChange(targetOf('git-common', '/repo/.git'), {
      type: 'update',
      path: '/repo/.git/HEAD'
    }).structureAttribution
  ).toEqual({ kind: 'external' })
  expect(
    classifyWorktreeBaseChange(targetOf('git-common', '/repo/.git'), {
      type: 'update',
      path: '/repo/.git/worktrees'
    }).structureAttribution
  ).toBeUndefined()

  const attrRepo = 'attr-create-repo'
  const rootRepo = 'attr-root-repo'
  const removeRepo = 'attr-remove-repo'
  let releaseAll!: () => void
  const gate = new Promise<void>((resolve) => {
    releaseAll = resolve
  })
  const holdsAll = [
    runOrcaWorktreeMutation(attrRepo, () => gate, {
      maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS,
      targetPaths: ['/ws/feature', '/ws/caf\u00e9']
    }),
    runOrcaWorktreeMutation(rootRepo, () => gate, {
      maxHoldMs: WORKTREE_CREATE_MUTATION_MAX_HOLD_MS,
      targetPaths: ['/', 'C:\\']
    }),
    runOrcaWorktreeMutation(removeRepo, () => gate, {
      maxHoldMs: WORKTREE_REMOVE_MUTATION_MAX_HOLD_MS
    })
  ]

  expect(
    isWatchedWorktreeStructureExternalToCreate(
      attrRepo,
      { kind: 'worktree-path', path: '/ws/cafe\u0301' },
      Date.now(),
      'darwin'
    )
  ).toBe(false)
  for (const [entryKey, external] of [
    ['feature', false],
    ['feature1', false],
    ['feature-2', true],
    ['feature0', true],
    ['other', true]
  ] as const) {
    expect(
      isWatchedWorktreeStructureExternalToCreate(attrRepo, { kind: 'git-admin-entry', entryKey })
    ).toBe(external)
  }
  expect(isWatchedWorktreeStructureExternalToCreate(attrRepo, { kind: 'external' })).toBe(true)
  expect(
    isWatchedWorktreeStructureExternalToCreate(rootRepo, { kind: 'git-admin-entry', entryKey: '1' })
  ).toBe(true)
  expect(holdsWatchedWorktreeStructure(attrRepo, Date.now(), { hasExternalStructure: true })).toBe(
    false
  )
  expect(
    holdsWatchedWorktreeStructure(removeRepo, Date.now(), { hasExternalStructure: true })
  ).toBe(true)

  releaseAll()
  await Promise.all(holdsAll)
  await vi.advanceTimersByTimeAsync(4_000)
  for (const repoId of [attrRepo, rootRepo, removeRepo]) {
    expect(holdsWatchedWorktreeStructure(repoId)).toBe(false)
  }
})
