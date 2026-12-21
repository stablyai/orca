// The username sweep with the real runtime index: it never boots a stopped distro and never throws (E9).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  setBackgroundWslGitGate,
  setLocalGitRuntimeRouter
} from '../../git/command-runner/host-routing/local-git-runtime-route'

// The last step before a Git child starts: what reaches it would spawn (wsl.exe when it names a distro).
const { startGit } = vi.hoisted(() => ({
  startGit: vi.fn(async (_options: { wslDistro?: string }) => ({
    stdout: 'github.user\ndev\0',
    stderr: ''
  }))
}))
vi.mock('../../git/command-runner/host-routing/missing-git-spawn-cwd', () => ({
  runUnlessGitCwdKnownMissing: (options: { wslDistro?: string }) => startGit(options)
}))

import { enrichRepoGitUsernames } from './repo-git-username-enrichment'

const platform = process.platform
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  setLocalGitRuntimeRouter(null)
  setBackgroundWslGitGate(null)
})

const repo = (id: string): Repo => ({
  id,
  path: `C:\\src\\${id}`,
  displayName: id,
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
})

// Resolves once the sweep has ended, whether or not it wrote anything.
function sweep(
  store: Omit<Parameters<typeof enrichRepoGitUsernames>[0], 'getRepos'>,
  rows: Repo[]
) {
  return new Promise<void>((resolve) => {
    let pass = 0
    const full = {
      ...store,
      getRepos: () => {
        pass++
        if (pass === 1) {
          queueMicrotask(() => enrichRepoGitUsernames(full))
          return rows
        }
        resolve()
        return []
      }
    }
    enrichRepoGitUsernames(full)
  })
}

it('starts no WSL Git for a project-less repo under a WSL default whose distro is stopped', async () => {
  setLocalGitRuntimeRouter(() => 'Ubuntu')
  setBackgroundWslGitGate(async () => false)
  await sweep(
    {
      getProjects: () => [],
      getSettings: () => ({
        experimentalWslHosts: true,
        localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' }
      }),
      setResolvedRepoGitUsername: () => true
    },
    [repo('orphan')]
  )
  expect(startGit.mock.calls.filter(([options]) => options.wslDistro)).toEqual([])
})

it('probes a project inheriting a WSL default with no distro on the host, without throwing', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const writes: string[] = []
  await sweep(
    {
      getProjects: () => [
        {
          id: 'p-b',
          displayName: 'b',
          badgeColor: 'blue',
          sourceRepoIds: ['inherits'],
          createdAt: 0,
          updatedAt: 0
        }
      ],
      getSettings: () => ({
        experimentalWslHosts: true,
        localWindowsRuntimeDefault: { kind: 'wsl', distro: null }
      }),
      setResolvedRepoGitUsername: (_repo, username) => {
        writes.push(username)
        return true
      }
    },
    [repo('inherits')]
  )
  expect(error).not.toHaveBeenCalled()
  expect(writes).toEqual(['dev'])
})
