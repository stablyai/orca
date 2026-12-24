// A paired client's default-branch read never starts a stopped distro (E9); only its Retry does.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../wsl/discovery/wsl-background-distro-gate'
import {
  runAdmittedWslGit,
  setBackgroundWslGitGate,
  setLocalGitRuntimeRouter
} from '../../git/command-runner/host-routing/local-git-runtime-route'

type GitOptions = { cwd: string; admissionTier?: 'background' }

const runGit = vi.fn(async (_cwd: string) => {})
const admittedRead = <T>(options: GitOptions, result: T): Promise<T> =>
  runAdmittedWslGit({ ...options, wslDistro: 'Ubuntu' }, async () => {
    await runGit(options.cwd)
    return result
  })

vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../git/refs/resolution/repo-default-base-ref', () => ({
  gitExecOptions: (cwd: string, options: object) => ({ cwd, ...options }),
  readDefaultBaseRefWithLocalGit: (options: GitOptions) => admittedRead(options, 'origin/main')
}))
vi.mock('../../git/refs/snapshot/branch-ref-snapshot', () => ({
  snapshotRemoteNames: (cwd: string, options: object) =>
    admittedRead({ cwd, ...options }, ['origin'])
}))

import { RuntimeRepositoryRefQueries } from './runtime-repository-ref-queries'

const platform = process.platform
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  setLocalGitRuntimeRouter(() => 'Ubuntu')
  setBackgroundWslGitGate(async () => false)
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  setLocalGitRuntimeRouter(null)
  setBackgroundWslGitGate(null)
})

it("refuses a stopped distro's default branch until the user's Retry wakes it", async () => {
  const queries = new RuntimeRepositoryRefQueries({
    resolveRepo: async () => ({
      id: 'repo',
      path: 'C:\\src\\app',
      displayName: 'app',
      badgeColor: '',
      addedAt: 0,
      kind: 'git'
    })
  })

  expect(await queries.getDefault('repo')).toEqual({
    defaultBaseRef: null,
    remoteCount: 0,
    refusedWslDistro: 'Ubuntu',
    refusedWslDistroState: 'stopped'
  })
  expect(runGit).not.toHaveBeenCalled()

  expect(await queries.getDefault('repo', { wakeWslDistro: true })).toEqual({
    defaultBaseRef: 'origin/main',
    remoteCount: 1
  })
})
