// Perf contract (regression guard for #74679, reverted in #74913): background Git username
// enrichment reads getRepos once with zero project/settings reads, never consults the router off
// Windows, calls the router once per repo on Windows, and stops a refused repo after 1 Git / 0 gh.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { GitExecOptions } from '../../git/command-runner/git-exec-options'
import type * as GateModule from '../../wsl/discovery/wsl-background-distro-gate'

const { readWslDistroRunningState, gitExecFileAsync, ghExecFileAsync } = vi.hoisted(() => ({
  readWslDistroRunningState: vi.fn<() => Promise<'running' | 'stopped'>>(async () => 'stopped'),
  gitExecFileAsync: vi.fn<
    (args: string[], options: GitExecOptions) => Promise<{ stdout: string; stderr: string }>
  >(async () => ({ stdout: 'github.user\ndev\0', stderr: '' })),
  ghExecFileAsync: vi.fn(async () => ({ stdout: '', stderr: '' }))
}))

vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof GateModule>()),
  readWslDistroRunningState: () => readWslDistroRunningState()
}))
vi.mock('../../git/command-runner/git-exec-file', () => ({ gitExecFileAsync }))
vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({ ghExecFileAsync }))

import {
  setLocalGitRuntimeRouter,
  WslGitSkippedError
} from '../../git/command-runner/host-routing/local-git-runtime-route'
import { resetWslStoppedDistroHoldsForTests } from '../../wsl/filesystem/wsl-stopped-distro-hold'
import { enrichRepoGitUsernames } from './repo-git-username-enrichment'

const originalPlatform = process.platform

function makeRepo(id: string, path: string): Repo {
  return { id, path, displayName: id, badgeColor: '#000000', addedAt: 0, kind: 'git' }
}

async function runSweep(store: Parameters<typeof enrichRepoGitUsernames>[0]): Promise<void> {
  await new Promise<void>((resolve) => {
    enrichRepoGitUsernames(store, { onChanged: resolve })
  })
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve()
  }
}

beforeEach(() => {
  resetWslStoppedDistroHoldsForTests()
  readWslDistroRunningState.mockReset()
  gitExecFileAsync.mockReset()
  ghExecFileAsync.mockReset()
  gitExecFileAsync.mockResolvedValue({ stdout: 'github.user\ndev\0', stderr: '' })
})

afterEach(() => {
  setLocalGitRuntimeRouter(null)
  resetWslStoppedDistroHoldsForTests()
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

it.each([20, 200])(
  'reads getRepos once, 0 projects/settings, and 0 router calls off Windows across %i repos',
  async (repoCount) => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const repos = Array.from({ length: repoCount }, (_, i) =>
      makeRepo(`off-win-${repoCount}-${i}`, `C:\\code\\off-win-${repoCount}\\repo-${i}`)
    )
    const router = vi.fn(() => 'Ubuntu')
    setLocalGitRuntimeRouter(router)

    const getRepos = vi.fn(() => repos)
    const getProjects = vi.fn(() => [])
    const getSettings = vi.fn(() => ({}))
    const store = {
      getRepos,
      getProjects,
      getSettings,
      setResolvedRepoGitUsername: vi.fn(() => true)
    }

    await runSweep(store)

    expect(getRepos).toHaveBeenCalledTimes(1)
    expect(getProjects).toHaveBeenCalledTimes(0)
    expect(getSettings).toHaveBeenCalledTimes(0)
    expect(router).toHaveBeenCalledTimes(0)
  }
)

it.each([20, 200])(
  'reads getRepos once, 0 projects/settings, and 1 router call per repo on Windows across %i repos',
  async (repoCount) => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    readWslDistroRunningState.mockResolvedValue('stopped')

    const hostRepo = makeRepo(`win-host-${repoCount}`, `C:\\code\\win-${repoCount}\\host`)
    const repos = [
      ...Array.from({ length: repoCount - 1 }, (_, i) =>
        makeRepo(`win-wsl-${repoCount}-${i}`, `C:\\code\\win-${repoCount}\\wsl-${i}`)
      ),
      hostRepo
    ]
    const router = vi.fn((cwd: string) => (cwd === hostRepo.path ? undefined : 'Ubuntu'))
    setLocalGitRuntimeRouter(router)

    const getRepos = vi.fn(() => repos)
    const getProjects = vi.fn(() => [])
    const getSettings = vi.fn(() => ({}))
    const store = {
      getRepos,
      getProjects,
      getSettings,
      setResolvedRepoGitUsername: vi.fn(() => true)
    }

    await runSweep(store)

    expect(getRepos).toHaveBeenCalledTimes(1)
    expect(getProjects).toHaveBeenCalledTimes(0)
    expect(getSettings).toHaveBeenCalledTimes(0)
    expect(router).toHaveBeenCalledTimes(repoCount)
    expect(gitExecFileAsync).toHaveBeenCalledTimes(1)
    expect(ghExecFileAsync).toHaveBeenCalledTimes(0)
  }
)

it('makes exactly 1 Git exec and 0 gh execs for a refused WSL repo', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  readWslDistroRunningState.mockResolvedValue('running')

  const wslRepo = makeRepo('refused-perf-wsl', 'C:\\code\\refused-perf\\wsl')
  const hostRepo = makeRepo('refused-perf-host', 'C:\\code\\refused-perf\\host')
  const router = vi.fn((cwd: string) => (cwd === wslRepo.path ? 'Ubuntu' : undefined))
  setLocalGitRuntimeRouter(router)

  gitExecFileAsync.mockImplementation(async (_args, options) => {
    if (options.cwd === wslRepo.path) {
      throw new WslGitSkippedError('Ubuntu', 'distro-stopped')
    }
    return { stdout: 'github.user\nhost-dev\0', stderr: '' }
  })

  const getRepos = vi.fn(() => [wslRepo, hostRepo])
  const getProjects = vi.fn(() => [])
  const getSettings = vi.fn(() => ({}))
  const store = {
    getRepos,
    getProjects,
    getSettings,
    setResolvedRepoGitUsername: vi.fn(() => true)
  }

  await runSweep(store)

  const wslGitCalls = gitExecFileAsync.mock.calls.filter(
    ([, options]) => options.cwd === wslRepo.path
  )
  expect(getRepos).toHaveBeenCalledTimes(1)
  expect(getProjects).toHaveBeenCalledTimes(0)
  expect(getSettings).toHaveBeenCalledTimes(0)
  expect(wslGitCalls).toHaveLength(1)
  expect(ghExecFileAsync).toHaveBeenCalledTimes(0)
})
