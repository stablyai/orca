import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as WorktreeRecords from '../../git/worktrees/catalog/worktree-list-from-records'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { scanWorkspaceCleanup } from '../../ipc/workspace-cleanup/workspace-cleanup-scan'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import type * as WslGate from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  disposeCleanupScenarios,
  git,
  makePR,
  runCleanupScenario
} from './workspace-cleanup-removal-scenario.test-fixture'

const linked = vi.hoisted((): { stoppedDistro: string | null } => ({ stoppedDistro: null }))

vi.mock('../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof WslGate>()),
  blockedWslDistroForPath: async (path: string) =>
    path.includes('stopped') ? { distro: 'Ubuntu', state: 'stopped' } : null
}))
vi.mock('../../git/worktrees/catalog/worktree-list-from-records', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeRecords>()),
  findStoppedLinkedWorktreeDistro: async () => linked.stoppedDistro
}))
installRealWorkerThreadChildProcesses()

const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-distro-')))
afterEach(() => {
  linked.stoppedDistro = null
  disposeCleanupScenarios()
  rmSync(root, { recursive: true, force: true })
})

it('does not read a worktree in a stopped distro, and still reads the others', async () => {
  const path = join(root, 'repo')
  mkdirSync(path)
  git(path, ['init', '--quiet', '-b', 'main'])
  writeFileSync(join(path, 'file.txt'), 'one')
  git(path, ['add', '.'])
  const author = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
  git(path, [...author, 'commit', '--quiet', '-m', 'one'])
  git(path, ['worktree', 'add', '--quiet', '-b', 'stopped', join(root, 'stopped')])
  git(path, ['worktree', 'add', '--quiet', '-b', 'here', join(root, 'here')])
  const repo = { id: 'repo-1', path, displayName: 'Repo', badgeColor: '', addedAt: 0 }
  const store = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [repo],
    getRepo: () => repo,
    getWorktreeMeta: () => undefined,
    getWorktreeMetaForHost: () => undefined,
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
    blockers.includes('wsl-stopped')
  ])
  expect(seen.toSorted()).toEqual([
    ['here', true, false],
    ['stopped', null, true]
  ])
})

it('leaves a removal nobody asked for until the project has no stopped distro', async () => {
  linked.stoppedDistro = 'Ubuntu'
  const scenario = { pr: makePR({ state: 'merged' }) }
  const waiting = await runCleanupScenario({ ...scenario, branch: 'bot/hourly', unattended: true })
  expect(waiting.outcome).toMatchObject({ outcome: 'kept', keepCause: 'git-unknown' })
  const asked = await runCleanupScenario({ ...scenario, branch: 'bot/clicked' })
  expect(asked.outcome.outcome).toBe('removed')
})
