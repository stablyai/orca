// E9: background Git username enrichment must not boot a stopped WSL runtime distro or blank a
// saved username when WSL admission refuses a read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { GitExecOptions } from '../../git/command-runner/git-exec-options'
import type * as GateModule from '../../wsl/discovery/wsl-background-distro-gate'

const { readWslDistroRunningState, gitExecFileAsync, ghExecFileAsync } = vi.hoisted(() => ({
  readWslDistroRunningState: vi.fn<() => Promise<'running' | 'stopped'>>(async () => 'stopped'),
  gitExecFileAsync: vi.fn<
    (args: string[], options: GitExecOptions) => Promise<{ stdout: string; stderr: string }>
  >(async () => ({ stdout: '', stderr: '' })),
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
import { resolveLocalGitUsernameDetailed } from '../../git/repositories/git-username'
import { resetWslStoppedDistroHoldsForTests } from '../../wsl/filesystem/wsl-stopped-distro-hold'
import { enrichRepoGitUsernames } from './repo-git-username-enrichment'

const originalPlatform = process.platform

function makeRepo(id: string, path: string): Repo {
  return { id, path, displayName: id, badgeColor: 'blue', addedAt: 0, kind: 'git' }
}

async function runSweepUntilChanged(repos: Repo[], writes: [string, string][]): Promise<void> {
  await new Promise<void>((resolve) => {
    enrichRepoGitUsernames(
      {
        getRepos: () => repos,
        setResolvedRepoGitUsername: (target, username) => {
          writes.push([target.id, username])
          return true
        }
      },
      { onChanged: resolve }
    )
  })
  // Let enrichRepoGitUsernames's .finally() clear enrichmentInFlight before a follow-up sweep.
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve()
  }
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  resetWslStoppedDistroHoldsForTests()
  readWslDistroRunningState.mockReset()
  gitExecFileAsync.mockReset()
  ghExecFileAsync.mockReset()
})

afterEach(() => {
  setLocalGitRuntimeRouter(null)
  resetWslStoppedDistroHoldsForTests()
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

describe('background git username enrichment with WSL runtime distros', () => {
  it('skips a stopped runtime distro repo without running Git and retries once running', async () => {
    const wslRepo = makeRepo('wsl-stopped', 'C:\\src\\wsl-stopped-app')
    const hostRepo = makeRepo('host-stopped', 'C:\\src\\host-beside-stopped')
    setLocalGitRuntimeRouter((cwd) => (cwd === wslRepo.path ? 'Ubuntu' : undefined))
    readWslDistroRunningState.mockResolvedValue('stopped')
    gitExecFileAsync.mockImplementation(async (_args, options) => ({
      stdout: options.cwd === wslRepo.path ? 'github.user\nwsl-dev\0' : 'github.user\nhost-dev\0',
      stderr: ''
    }))

    const writes: [string, string][] = []
    await runSweepUntilChanged([wslRepo, hostRepo], writes)

    expect(gitExecFileAsync.mock.calls.map(([, options]) => options.cwd)).toEqual([hostRepo.path])
    expect(gitExecFileAsync.mock.calls[0]?.[1].admissionTier).toBe('background')
    expect(ghExecFileAsync).not.toHaveBeenCalled()
    expect(writes).toEqual([[hostRepo.id, 'host-dev']])

    // Once the distro runs, the skipped repo is still unattempted and gets probed on the next sweep.
    readWslDistroRunningState.mockResolvedValue('running')
    resetWslStoppedDistroHoldsForTests()
    await runSweepUntilChanged([wslRepo, hostRepo], writes)

    expect(gitExecFileAsync.mock.calls.map(([, options]) => options.cwd)).toEqual([
      hostRepo.path,
      wslRepo.path
    ])
    expect(writes).toEqual([
      [hostRepo.id, 'host-dev'],
      [wslRepo.id, 'wsl-dev']
    ])
  })

  it('preserves stored username on WslGitSkippedError, stops after 1 Git exec and 0 gh execs, and retries', async () => {
    const wslRepo = makeRepo('wsl-refused', 'C:\\src\\wsl-refused-app')
    const hostRepo = makeRepo('host-refused', 'C:\\src\\host-beside-refused')
    setLocalGitRuntimeRouter((cwd) => (cwd === wslRepo.path ? 'Ubuntu' : undefined))
    readWslDistroRunningState.mockResolvedValue('running')

    let refuseWsl = true
    gitExecFileAsync.mockImplementation(async (_args, options) => {
      if (options.cwd === wslRepo.path) {
        if (refuseWsl) {
          throw new WslGitSkippedError('Ubuntu', 'distro-stopped')
        }
        return { stdout: 'github.user\nwsl-recovered\0', stderr: '' }
      }
      return { stdout: 'github.user\nhost-dev\0', stderr: '' }
    })

    const writes: [string, string][] = []
    await runSweepUntilChanged([wslRepo, hostRepo], writes)

    const refusedCalls = gitExecFileAsync.mock.calls.filter(
      ([, options]) => options.cwd === wslRepo.path
    )
    expect(refusedCalls.map(([args]) => args)).toEqual([['config', '--list', '-z']])
    expect(refusedCalls[0]?.[1].admissionTier).toBe('background')
    expect(ghExecFileAsync).not.toHaveBeenCalled()
    expect(writes).toEqual([[hostRepo.id, 'host-dev']])

    // Refusal leaves the location unattempted, so the next sweep probes and writes the username.
    refuseWsl = false
    await runSweepUntilChanged([wslRepo, hostRepo], writes)

    expect(writes).toEqual([
      [hostRepo.id, 'host-dev'],
      [wslRepo.id, 'wsl-recovered']
    ])
  })

  it('short-circuits remaining Git calls and skips gh when WslGitSkippedError occurs mid-probe', async () => {
    const repoPath = 'C:\\src\\wsl-mid-probe'
    gitExecFileAsync.mockImplementation(async (args) => {
      if (args[0] === 'config' && args[1] === '--list') {
        return { stdout: '', stderr: '' }
      }
      if (args[0] === 'remote' && args[1] === '-v') {
        return { stdout: 'origin\thttps://github.com/org/repo.git (fetch)\n', stderr: '' }
      }
      throw new WslGitSkippedError('Ubuntu', 'distro-stopped')
    })

    const result = await resolveLocalGitUsernameDetailed(repoPath, { admissionTier: 'background' })

    expect(result).toEqual({ username: '', authoritative: false, wslSkipped: true })
    expect(gitExecFileAsync).toHaveBeenCalledTimes(3)
    expect(ghExecFileAsync).not.toHaveBeenCalled()
  })
})
