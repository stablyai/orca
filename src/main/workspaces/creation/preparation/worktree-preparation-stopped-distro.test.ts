import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { git } from '../../../git/worktrees/catalog/core-worktree-repo.test-fixture'
import type * as WorktreeRecords from '../../../git/worktrees/catalog/worktree-list-from-records'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { trackWslDistroSeenRunning } from '../../../wsl/discovery/wsl-distro-seen-running'
import {
  holdWslDistroStopped,
  resetWslStoppedDistroHoldsForTests
} from '../../../wsl/filesystem/wsl-stopped-distro-hold'
import {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests
} from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import { prepareLocalWorktreeRootUnlessStopped } from '../worktree-root-preparation'
import {
  _resetWorktreeCreatePreparationsForTests,
  consumePreparedWorktreeCreate,
  prepareWorktreeCreateForRepo
} from './worktree-create-preparation'
import { preparationPathKey } from './worktree-create-preparation-claim'
import { discardRepoPreparations } from './worktree-create-preparation-pool'
import { releaseWorktreeCreatePreparationsForRepo } from './worktree-create-preparation-project-removal'
import { prepareUnlessDistroStopped } from './worktree-preparation-stopped-distro'

const linked = vi.hoisted((): { inStoppedDistro: boolean; asked: number } => ({
  inStoppedDistro: false,
  asked: 0
}))
vi.mock('../../../git/worktrees/catalog/worktree-list-from-records', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeRecords>()),
  mayWorktreeWorkStartDistro: async () => {
    linked.asked += 1
    return linked.inStoppedDistro
  }
}))
const touched = vi.hoisted((): string[] => [])
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    mkdir: async (path: string, options?: { recursive: boolean }) =>
      path.startsWith('\\\\') ? void touched.push(path) : fs.mkdir(path, options)
  }
})
installRealWorkerThreadChildProcesses()

let root = ''
let repo: Repo
const store = partialRuntimeStore({
  getProjects: () => [],
  getRepos: () => [repo],
  getRepoForHost: (id, hostId) => (id === repo.id && hostId === 'local' ? repo : undefined),
  getSettings: () => ({ workspaceDir: join(root, 'workspaces'), nestWorkspaces: false })
})
const prepare = () => prepareWorktreeCreateForRepo(store, repo, 'main')
const prepared = () =>
  git(repo.path, ['worktree', 'list', '--porcelain'])
    .split('\n')
    .filter((line) => line.startsWith('worktree ') && line.includes('.orca-preparing'))

/** Runs `work` while the distro is stopped, until it has asked about that. */
async function whileStopped(work: () => unknown): Promise<void> {
  linked.inStoppedDistro = true
  linked.asked = 0
  await work()
  await vi.waitFor(() => expect(linked.asked).toBeGreaterThan(0))
  linked.inStoppedDistro = false
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-preparation-distro-')))
  repo = {
    id: 'repo',
    path: join(root, 'repo'),
    displayName: 'repo',
    badgeColor: '#000',
    addedAt: 0
  }
  mkdirSync(repo.path)
  git(repo.path, ['init', '--quiet', '-b', 'main'])
  writeFileSync(join(repo.path, 'a.txt'), 'one')
  git(repo.path, ['add', '.'])
  const author = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
  git(repo.path, [...author, 'commit', '--quiet', '-m', 'one'])
})

afterEach(async () => {
  linked.inStoppedDistro = false
  await _resetWorktreeCreatePreparationsForTests()
  rmSync(root, { recursive: true, force: true })
})

it('does not prepare a checkout for a removed local repo when its SSH twin remains', async () => {
  const sshTwin: Repo = { ...repo, path: '/remote/repo', connectionId: 'box' }
  const remainingStore = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [sshTwin],
    getRepo: () => sshTwin,
    getRepoForHost: (id, hostId) =>
      id === sshTwin.id && hostId === 'ssh:box' ? sshTwin : undefined,
    getSettings: () => ({ workspaceDir: join(root, 'workspaces'), nestWorkspaces: false })
  })

  await prepareWorktreeCreateForRepo(remainingStore, repo, 'main')

  expect(prepared()).toEqual([])
})

it('neither prepares nor discards a checkout while a linked worktree is in a stopped distro', async () => {
  await whileStopped(prepare)
  expect(prepared()).toEqual([])

  await prepare()
  expect(prepared()).toHaveLength(1)
  await whileStopped(() => discardRepoPreparations(preparationPathKey(repo.path)))
  expect(prepared()).toHaveLength(1)
})

it('prepares no replacement after a create while a linked worktree is in a stopped distro', async () => {
  await prepare()
  const attempt = await consumePreparedWorktreeCreate({
    repoPath: repo.path,
    workspaceRoot: join(root, 'workspaces'),
    worktreePath: join(root, 'workspaces', 'first'),
    branch: 'first',
    baseBranch: 'main'
  })
  expect(attempt.status).toBe('hit')
  // Asked for during the create, so it waits until the create is done.
  await prepare()
  await whileStopped(() => attempt.rearm?.())
  expect(prepared()).toEqual([])
})

it('leaves a crashed checkout of a removed project while a linked worktree is in a stopped distro', async () => {
  const exitedPid = 999_999_999
  const id = `${exitedPid}-00000000-0000-4000-8000-000000000000`
  const crashed = join(root, 'workspaces', '.orca-preparing', id)
  const reason = `orca-create-preparation:v1:${exitedPid}:session`
  git(repo.path, ['worktree', 'add', '--quiet', '--detach', crashed])
  git(repo.path, ['worktree', 'lock', '--reason', reason, crashed])

  await whileStopped(() => releaseWorktreeCreatePreparationsForRepo(store, repo))
  expect(prepared()).toHaveLength(1)

  releaseWorktreeCreatePreparationsForRepo(store, repo)
  await vi.waitFor(() => expect(prepared()).toEqual([]), { timeout: 10_000 })
})

it('leaves a location for new worktrees in a stopped or offline distro alone in the background', async () => {
  const location = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\trees'
  const drive: Repo = { ...repo, path: 'C:\\src\\app', worktreeBasePath: location }
  const work = async () => {
    touched.length = 0
    await prepareLocalWorktreeRootUnlessStopped(store, drive)
    const args = { repoPath: drive.path, baseBranch: 'main', canonicalBase: 'main', options: {} }
    await prepareUnlessDistroStopped({ ...args, workspaceRoot: location }, async () => {
      touched.push('spare checkout')
    })
    return touched
  }
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const running = trackWslDistroSeenRunning('Ubuntu')
  try {
    holdWslDistroStopped('Ubuntu')
    expect(await work()).toEqual([])
    resetWslStoppedDistroHoldsForTests()
    running.note()
    expect(await work()).toEqual([location, 'spare checkout'])
    noteWslBridgeOffline(true)
    expect(await work()).toEqual([])
  } finally {
    running.release()
    Object.defineProperty(process, 'platform', platform)
    resetWslBridgeOfflineForTests()
    resetWslStoppedDistroHoldsForTests()
  }
})
