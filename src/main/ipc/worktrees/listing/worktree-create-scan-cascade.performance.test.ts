// Perf contracts from the internal desktop-catalog storm report, following #55593's shared catalog
// owner: an Orca create costs one `git worktree list`, not one per trailing watcher echo (the .git
// watcher mid-add and at add end, then the base marker poller a poll later); workspace-cleanup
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
import { runOrcaWorktreeMutation } from './orca-worktree-mutation-echo'
import { runWorktreeChangeInvalidators } from './worktree-change-invalidators'
import {
  scheduleWorktreeBaseNotification,
  type WorktreeBaseNotificationWatch
} from '../creation/worktree-base-directory-notifications'
import { EMPTY_HEAD_IDENTITY_SCOPE } from '../creation/worktree-head-identity-scope'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { markLocalWorktreeMetadataPruneStarted } from '../../../workspaces/catalog/local-worktree-metadata-prune-gate'
import { listCleanupGitWorktrees } from '../../workspace-cleanup/workspace-cleanup-worktree-listing'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'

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
  await git(['init', '-q'], repoPath)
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
  vi.useRealTimers()
  await removeTree(scratchDir)
})

const minimalStore = { getSettings: () => ({}), getRepos: () => [repo] }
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
  // The desktop create's own `notifyWorktreesChanged` once its checkout is ready.
  const notifyCreated = (): void => {
    runWorktreeChangeInvalidators(repo.id)
    rendererWindow.webContents.send('worktrees:changed')
  }
  return { gitCommon: join(repo.path, '.git'), notice, notifyCreated, settle, rendererLists }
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

it('releases echoes already covered by the create notice without another list', async () => {
  const { gitCommon, notice, notifyCreated, settle, rendererLists } = rendererHarness()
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
  // Startup terminals spawned; the create invalidates and the renderer re-lists after every echo arrived.
  notifyCreated()
  // That listing's hygiene pass completes, as it does in the app.
  await settle()
  markLocalWorktreeMetadataPruneStarted(repo.id)
  await settle(5_000)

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
