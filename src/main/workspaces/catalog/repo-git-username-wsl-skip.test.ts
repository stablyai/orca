// A WSL Git call refused after the running check (the distro stopped in between) learns nothing.
import { describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { WslGitSkippedError } from '../../git/command-runner/host-routing/local-git-runtime-route'

const { gitExecFileAsync } = vi.hoisted(() => ({ gitExecFileAsync: vi.fn() }))

vi.mock('../../git/command-runner/git-exec-file', () => ({ gitExecFileAsync }))
vi.mock('../execution-host/project-runtime-git-options', () => ({
  indexProjectRuntimeReadGitOptions: (_store: unknown, repos: readonly Repo[]) =>
    new Map(repos.filter((r) => r.id === 'wsl-runtime').map((r) => [r, { wslDistro: 'Ubuntu' }]))
}))
vi.mock('../../wsl/filesystem/wsl-unc-access-gate', () => ({
  wslDistroForPath: (_path: string, wslDistro?: string | null) => wslDistro ?? null,
  blockedWslDistroForPath: async () => null
}))

import { enrichRepoGitUsernames } from './repo-git-username-enrichment'

const repo: Repo = {
  id: 'wsl-runtime',
  path: 'C:\\src\\wsl-runtime',
  displayName: 'wsl-runtime',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
}

describe('git username enrichment when WSL refuses its Git', () => {
  it('keeps the saved username and probes again on the next pass', async () => {
    let pass = 0
    gitExecFileAsync.mockImplementation(async (args: string[]) => {
      if (pass === 1) {
        throw new WslGitSkippedError('Ubuntu', 'distro-stopped')
      }
      if (args.join(' ') === 'config --list -z') {
        return { stdout: 'github.user\ndev\0', stderr: '' }
      }
      throw new Error(`unexpected git ${args.join(' ')}`)
    })
    const writes: string[] = []
    let thirdPassStarted: () => void = () => {}
    const store = {
      getRepos: (): Repo[] => {
        pass++
        if (pass === 2) {
          // Once pass 2 is in flight, queues pass 3, whose start proves pass 2 finished.
          queueMicrotask(() => enrichRepoGitUsernames(store))
        }
        if (pass === 3) {
          thirdPassStarted()
          return []
        }
        return [repo]
      },
      setResolvedRepoGitUsername: (_repo: unknown, username: string) => {
        writes.push(username)
        return true
      }
    }
    await new Promise<void>((resolve) => {
      thirdPassStarted = resolve
      enrichRepoGitUsernames(store)
      // Asked again while the first pass runs: the next pass starts when it ends.
      enrichRepoGitUsernames(store)
    })
    expect(writes).toEqual(['dev'])
  })
})
