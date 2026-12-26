import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as WorktreeRecords from '../../git/worktrees/catalog/worktree-list-from-records'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { scanWorkspaceCleanup } from '../../ipc/workspace-cleanup/workspace-cleanup-scan'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import {
  getDefaultWorkspaceCleanupRules,
  type ResolvedWorkspaceCleanupPolicy
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import type * as WslGate from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  disposeCleanupScenarios,
  git,
  makePR,
  NOW,
  runCleanupScenario
} from './workspace-cleanup-removal-scenario.test-fixture'

const linked = vi.hoisted(
  (): { held: false | 'stopped' | 'unconfirmed'; repoStopped: boolean } => ({
    held: false,
    repoStopped: false
  })
)

vi.mock('../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof WslGate>()
  return {
    ...actual,
    blockedWslDistroForPath: async (path: string) =>
      path.includes('stopped') ? { distro: 'Ubuntu', state: 'stopped' } : null,
    assertWslUncPathRunning: async () => {
      if (linked.repoStopped) {
        throw new actual.WslDistroStoppedError('Ubuntu')
      }
    }
  }
})
vi.mock('../../git/worktrees/catalog/worktree-list-from-records', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeRecords>()),
  mayWorktreeWorkStartDistro: async () => linked.held
}))
installRealWorkerThreadChildProcesses()

const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-distro-')))
afterEach(() => {
  vi.useRealTimers()
  linked.held = false
  linked.repoStopped = false
  disposeCleanupScenarios()
  rmSync(root, { recursive: true, force: true })
})

it('looks at nothing in a stopped distro, and still reads the others', async () => {
  const path = join(root, 'repo')
  mkdirSync(path)
  git(path, ['init', '--quiet', '-b', 'main'])
  writeFileSync(join(path, 'file.txt'), 'one')
  git(path, ['add', '.'])
  const author = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
  git(path, [...author, 'commit', '--quiet', '-m', 'one'])
  git(path, ['worktree', 'add', '--quiet', '-b', 'stopped', join(root, 'stopped')])
  git(path, ['worktree', 'add', '--quiet', '-b', 'here', join(root, 'here')])
  // Its lock counts as left behind once a look says the folder is gone.
  git(path, ['worktree', 'add', '--quiet', '-b', 'locked', join(root, 'stopped-locked')])
  git(path, ['worktree', 'lock', '--reason', 'initializing', join(root, 'stopped-locked')])
  rmSync(join(root, 'stopped-locked'), { recursive: true })
  git(path, ['worktree', 'add', '--quiet', '-b', 'multi', join(root, 'multi')])
  git(path, ['worktree', 'add', '--quiet', '-b', 'member', join(root, 'stopped-member')])
  const checkout = (relativePath: string, name: string): TaskFolderMemberCheckout => ({
    memberId: name,
    kind: 'git',
    displayName: name,
    sourcePath: path,
    checkoutPath: relativePath === '.' ? join(root, 'multi') : join(root, relativePath),
    relativePath,
    branch: name
  })
  const multiId = `repo-1::${join(root, 'multi')}`
  const multi = mergeWorktreeMetaForWrite(undefined, {
    taskFolderMembers: [checkout('.', 'multi'), checkout('stopped-member', 'member')]
  })
  const repo = { id: 'repo-1', path, displayName: 'Repo', badgeColor: '', addedAt: 0 }
  const store = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [repo],
    getRepo: () => repo,
    getWorktreeMeta: () => undefined,
    getWorktreeMetaForHost: (id) => (id === multiId ? multi : undefined),
    getAllWorktreeMeta: () => ({}),
    getSettings: () => ({}),
    getGitHubCache: () => ({ pr: {}, issue: {} })
  })
  const worktreeIds = (await listWorktreesStrict(path))
    .filter((worktree) => !worktree.isMainWorktree)
    .map((worktree) => `${repo.id}::${worktree.path}`)

  const { candidates } = await scanWorkspaceCleanup(store, { worktreeIds })

  const seen = candidates.map(({ branch, git, blockers }) => [
    branch,
    git.clean,
    blockers.includes('wsl-stopped'),
    git.stoppedWslDistro,
    blockers.includes('locked-by-git')
  ])
  expect(seen.toSorted()).toEqual([
    ['here', true, false, undefined, false],
    ['locked', null, true, 'Ubuntu', true],
    ['member', null, true, 'Ubuntu', false],
    ['multi', null, true, 'Ubuntu', false],
    ['stopped', null, true, 'Ubuntu', false]
  ])
  const policy: ResolvedWorkspaceCleanupPolicy = {
    source: 'global',
    inactiveActionSupported: true,
    rules: {
      ...getDefaultWorkspaceCleanupRules(),
      inactive: { enabled: true, afterDays: 30, action: 'delete' }
    }
  }
  const stopped = candidates.find(({ branch }) => branch === 'stopped')!
  const unconfirmed = { ...stopped, git: { ...stopped.git, stoppedWslDistro: undefined } }
  const afterDays = stopped.lastActivityAt + 31 * 24 * 60 * 60 * 1000
  expect(
    [stopped, unconfirmed].map((row) => evaluateWorkspaceCleanup(row, policy, afterDays))
  ).toEqual([
    { action: 'keep', cause: 'wsl-stopped', reason: 'inactive' },
    { action: 'keep', cause: 'git-unknown', reason: 'inactive' }
  ])
})

it.each([
  ['stopped', 'wsl-stopped'],
  ['unconfirmed', 'git-unknown']
] as const)('leaves a removal nobody asked for while a distro is %s', async (held, keepCause) => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  linked.held = held
  const scenario = { pr: makePR({ state: 'merged' }) }
  const waiting = await runCleanupScenario({ ...scenario, branch: 'bot/hourly', trigger: 'hourly' })
  expect(waiting.outcome).toMatchObject({ outcome: 'kept', keepCause })
  const asked = await runCleanupScenario({ ...scenario, branch: 'bot/clicked', trigger: 'run-now' })
  expect(asked.outcome.outcome).toBe('removed')
})

it('names the reason for a project stored inside a stopped distro', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  linked.repoStopped = true
  const { outcome } = await runCleanupScenario({
    pr: makePR({ state: 'merged' }),
    branch: 'inside',
    trigger: 'hourly',
    lastActivityAt: NOW - 31 * 24 * 60 * 60 * 1000,
    rules: {
      ...getDefaultWorkspaceCleanupRules(),
      inactive: { enabled: true, afterDays: 30, action: 'delete' }
    }
  })
  expect(outcome).toMatchObject({ outcome: 'kept', keepCause: 'wsl-stopped' })
})
