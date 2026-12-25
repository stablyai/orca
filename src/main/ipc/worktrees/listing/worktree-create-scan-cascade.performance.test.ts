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
import type { BrowserWindow } from 'electron'
import type * as WorktreeListReader from '../../../git/worktrees/catalog/worktree-list-reader'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Store } from '../../../persistence/loading-store/store'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'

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
import { listDetectedGitWorktrees } from './detected-worktree-scan-cache'
import { registerDetectedWorktreeScanInvalidation } from './register-detected-worktree-scan-invalidation'
import {
  extendOrcaWorktreeSettle,
  runOrcaWorktreeMutation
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
import { removeRegisteredLocalWorktree } from '../removal/remove-registered-local-worktree'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { RuntimeWorkspaceCatalogEvents } from '../../../runtime/workspaces/catalog/runtime-workspace-catalog-events'
import { RuntimeWorkspaceChangeEvents } from '../../../runtime/workspaces/catalog/runtime-workspace-change-events'
import { runWorktreeChangeInvalidators } from '../../../workspaces/catalog/worktree-change-invalidators'
import {
  scheduleWorktreeBaseNotification,
  type WorktreeBaseNotificationWatch
} from '../creation/worktree-base-directory-notifications'
import { EMPTY_HEAD_IDENTITY_SCOPE } from '../creation/worktree-head-identity-scope'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { markLocalWorktreeMetadataPruneStarted } from '../../../workspaces/catalog/local-worktree-metadata-prune-gate'
import { listCleanupGitWorktrees } from '../../workspace-cleanup/workspace-cleanup-worktree-listing'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  _resetWorktreeCreatePreparationsForTests,
  consumePreparedWorktreeCreate,
  prepareWorktreeCreateForRepo
} from '../../../workspaces/creation/preparation/worktree-create-preparation'
import { listPreparations } from '../../../workspaces/creation/preparation/worktree-create-preparation-pool'
import {
  computeWorkspaceRootAsync,
  getWorktreePathSettings
} from '../../../workspaces/paths/worktree-logic'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()
registerDetectedWorktreeScanInvalidation()

let scratchDir = ''
let repo: Repo

async function git(args: string[], cwd: string): Promise<void> {
  await execFileAsync('git', args, { cwd })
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

function rendererHarness() {
  const relists: Promise<void>[] = []
  // Branches in each listing the renderer fetched after a catalog change notice.
  const rendererLists: string[][] = []
  const rendererWindow = {
    isDestroyed: () => false,
    webContents: {
      send: (channel: string) => {
        if (channel === 'worktrees:changed') {
          relists.push(
            listDetectedGitWorktrees(store, repo).then(({ gitWorktrees }) => {
              rendererLists.push(gitWorktrees.map((worktree) => worktree.branch))
              // Each listing's hygiene pass completes, as it does in the app.
              markLocalWorktreeMetadataPruneStarted(repo.id)
            })
          )
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: notifications use only isDestroyed and webContents.send.
  const mainWindow = rendererWindow as unknown as BrowserWindow
  const watch = (path: string): WorktreeBaseNotificationWatch => ({
    key: path,
    kind: 'base',
    path,
    repos: new Map([[repo.id, { repoId: repo.id, repoName: 'repo', nestWorkspaces: false }]]),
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
  })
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

it('releases echoes already covered by a later full notice without another list', async () => {
  const { gitCommon, notice, notifyChangedNow, settle, rendererLists } = rendererHarness()
  await listDetectedGitWorktrees(store, repo)
  const before = worktreeListRuns.count
  await runOrcaWorktreeMutation(repo.id, async () => {
    const result = await addWorktree(repo.path, join(scratchDir, 'feature'), 'feature', 'HEAD')
    notice(gitCommon)
    return result
  })
  notice(gitCommon)
  notice(scratchDir)
  await settle()
  // A full notice invalidates and the renderer re-lists after every echo arrived.
  notifyChangedNow()
  // That listing's hygiene pass completes, as it does in the app.
  await settle()
  markLocalWorktreeMetadataPruneStarted(repo.id)
  await settle(5_000)

  expect(rendererLists.at(-1)).toContain('refs/heads/feature')
  expect(worktreeListRuns.count - before).toBe(1)
})

it('lists twice for a desktop create whose immediate notice lands among its echoes', async () => {
  const { gitCommon, notice, notifyCreated, settle, rendererLists } = rendererHarness()
  await listDetectedGitWorktrees(store, repo)
  const before = worktreeListRuns.count
  await runOrcaWorktreeMutation(repo.id, async () => {
    const result = await addWorktree(repo.path, join(scratchDir, 'feature'), 'feature', 'HEAD')
    notice(gitCommon)
    return result
  })
  notice(gitCommon)
  await settle()
  // Startup terminals spawned; the create notifies before the base poller's echo.
  notifyCreated()
  await settle()
  await vi.advanceTimersByTimeAsync(1_200)
  notice(scratchDir)
  await settle(5_000)

  expect(rendererLists.at(-1)).toContain('refs/heads/feature')
  // The notice must reach the renderer at once; echoes after it cost the one held listing.
  expect(worktreeListRuns.count - before).toBe(2)
})

it('lists twice for a runtime create that notifies before any echo', async () => {
  const { gitCommon, notice, notifyCreated, settle, rendererLists } = rendererHarness()
  await listDetectedGitWorktrees(store, repo)
  const before = worktreeListRuns.count
  await runOrcaWorktreeMutation(repo.id, () =>
    addWorktree(repo.path, join(scratchDir, 'feature'), 'feature', 'HEAD')
  )
  notifyCreated()
  await settle()
  notice(gitCommon)
  await vi.advanceTimersByTimeAsync(1_200)
  notice(scratchDir)
  await settle(5_000)

  expect(rendererLists.at(-1)).toContain('refs/heads/feature')
  // Activation needs the row now; the echoes after the notice cost the one held listing.
  expect(worktreeListRuns.count - before).toBe(2)
})

async function armPreparation(): Promise<void> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preparation reads settings, repos and one repo.
  await prepareWorktreeCreateForRepo(minimalStore as never, repo, 'main')
}

async function listedPreparations(): Promise<number> {
  const { stdout } = await execFileAsync('git', ['worktree', 'list', '--porcelain'], {
    cwd: repo.path
  })
  return stdout.match(/^locked orca-create-preparation/gm)?.length ?? 0
}

async function preparedDesktopCreate(name: string, harness: ReturnType<typeof rendererHarness>) {
  const { gitCommon, notice, notifyCreated, settle } = harness
  const workspaceRoot = await computeWorkspaceRootAsync(
    repo.path,
    getWorktreePathSettings(repo, minimalStore.getSettings(), undefined)
  )
  const attempt = await runOrcaWorktreeMutation(repo.id, async () => {
    const consumed = await consumePreparedWorktreeCreate({
      repoPath: repo.path,
      workspaceRoot,
      worktreePath: join(workspaceRoot, name),
      branch: name,
      baseBranch: 'main'
    })
    // The preparation's admin entry moved and unlocked mid-create.
    notice(gitCommon)
    return consumed
  })
  expect(attempt.status).toBe('hit')
  notice(gitCommon)
  await settle(1_000)
  notice(join(scratchDir, 'ws'))
  // Setup and startup terminals run before the create notifies and rearms.
  await settle(1_500)
  notifyCreated()
  await settle()
  // createLocalWorktree rearms once the create finishes; a burst arms a replacement at once.
  const preparations = await listedPreparations()
  attempt.rearm?.()
  // Listing during the replacement's git worktree add can race a half-written commondir.
  await Promise.all(listPreparations().map((entry) => entry.ready))
  if ((await listedPreparations()) !== preparations) {
    notice(gitCommon)
    await settle(1_000)
    notice(join(scratchDir, 'ws'))
  }
  await settle(5_000)
}

it('lists once for a prepared create, and a burst rearm joins its echoes', async () => {
  const harness = rendererHarness()
  await listDetectedGitWorktrees(store, repo)
  await armPreparation()
  const single = worktreeListRuns.count
  await preparedDesktopCreate('feature-a', harness)
  const singleRuns = worktreeListRuns.count - single
  await armPreparation()
  const burst = worktreeListRuns.count
  await preparedDesktopCreate('feature-b', harness)

  expect(harness.rendererLists.at(-1)).toContain('refs/heads/feature-b')
  expect(singleRuns).toBe(1)
  // The burst rearms: notice, held echoes with the rearm's, and the pool's stale-preparation sweep.
  expect(worktreeListRuns.count - burst).toBe(3)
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
  // A paired client lists just before the external add, and its hygiene pass completes, so rows
  // cached past the release lack the add.
  await listDetectedGitWorktrees(store, repo)
  markLocalWorktreeMetadataPruneStarted(repo.id)
  await git(['worktree', 'add', '-q', '-b', 'external', join(scratchDir, 'external')], repo.path)
  notice(gitCommon)
  await settle(5_000)

  expect(rendererLists.at(-1)).toEqual(
    expect.arrayContaining(['refs/heads/feature', 'refs/heads/external'])
  )
})

it('serves workspace-cleanup listings from the sidebar owner', async () => {
  await listDetectedGitWorktrees(store, repo)
  const before = worktreeListRuns.count
  const first = await listCleanupGitWorktrees(store, repo, false)
  // A cleanup run lists each repo once per target batch, seconds apart: past the reuse window, an admin probe vouches for the rows.
  await vi.advanceTimersByTimeAsync(6_000)
  const batches = [first, await listCleanupGitWorktrees(store, repo, false)]
  expect(batches.map((batch) => batch.gitWorktrees.length)).toEqual([1, 1])
  expect(worktreeListRuns.count - before).toBe(0)
})

it('projects accepted background removal without rescanning Git and holds mid-remove watcher echoes', async () => {
  await git(['worktree', 'add', '-q', '-b', 'removable', join(scratchDir, 'removable')], repo.path)
  const recordsDir = join(scratchDir, 'removal-records')
  await mkdir(recordsDir, { recursive: true })
  await loadWorktreeRemovalRecords(recordsDir)

  const { gitCommon, notice, sendWorktreesChanged, settle, rendererLists } = rendererHarness()
  const initialScan = await listDetectedGitWorktrees(store, repo)
  markLocalWorktreeMetadataPruneStarted(repo.id)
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

  // Exercise real production publishWorktreeRemovalChange + notifyWorktreesChanged with a minimal window notifier adapter.
  const removalPublisher = {
    invalidateResolvedWorktreeCache: () => {},
    emitClientEvent: () => {},
    notifier: {
      worktreesChanged: (
        changedRepoId: string,
        _renamed?: { oldWorktreeId: string; newWorktreeId: string },
        options?: { invalidateGitScans?: boolean }
      ) => {
        if (options?.invalidateGitScans !== false) {
          runWorktreeChangeInvalidators(changedRepoId)
        }
        sendWorktreesChanged()
      }
    },
    notifyWorktreesChanged: RuntimeWorkspaceChangeEvents.prototype.notifyWorktreesChanged,
    publishWorktreeRemovalChange:
      RuntimeWorkspaceCatalogEvents.prototype.publishWorktreeRemovalChange
  }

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
      acquireFileWatcherRemoval: async () => ({
        finish: async () => {
          enteredGateFinish()
          await gateFinishRelease
        }
      }),
      closeFileWatchersForRemoval: async () => {},
      stopTerminalsForWorktree: async () => ({ stopped: 0 }),
      clearOptimisticReconcileToken: () => {},
      releaseRemovedWorktreeHostSessions: () => {},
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
    },
    options: {}
  } as unknown as WorktreeIpcContext

  const accepted = await removeRegisteredLocalWorktree(
    context,
    { worktreeId, force: true },
    repo,
    repo.id,
    listedWorktree,
    'local',
    undefined,
    {},
    false,
    true
  )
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
