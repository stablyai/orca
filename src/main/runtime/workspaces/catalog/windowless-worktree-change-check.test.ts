import type { Repo } from '#shared/repository/repo-types'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { notifyWorktreeActivity } from '../../../workspaces/catalog/worktree-activity-signal'
import { installWindowlessWorktreeChangeCheck } from './windowless-worktree-change-check'

// The reads themselves: any path that reaches this one would start its distro.
const read = vi.hoisted(() => vi.fn(async (_repoPath: string) => ({ fingerprint: 'changed' })))
vi.mock('./repo-worktree-admin-fingerprint', () => ({
  createLocalAdminFingerprintVerifier: (repo: Repo) => ({ probe: () => read(repo.path) })
}))

const platform = process.platform

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.useRealTimers()
  read.mockClear()
})

function installFor(
  worktreesByRepoPath: Record<string, string[]>,
  announce = (_id: string) => {},
  adminFingerprint: string | null = 'listed'
) {
  const repos = Object.keys(worktreesByRepoPath).map((path): Repo => ({
    id: path,
    path,
    displayName: path,
    badgeColor: '',
    addedAt: 0
  }))
  return installWindowlessWorktreeChangeCheck({
    getRepos: () => repos,
    repoScans: {
      peekObservation: (repo) => ({
        current: true,
        latestScanFailed: false,
        observation: {
          outcome: {
            kind: 'rows',
            worktrees: worktreesByRepoPath[repo.path]!.map((path) => ({
              path,
              head: '',
              branch: '',
              isBare: false,
              isMainWorktree: path === repo.path
            }))
          },
          startedAt: 0,
          completedAt: 0,
          confirmedAt: 0,
          generation: 0,
          revision: 0,
          adminFingerprint,
          startedBy: 'runtime',
          witness: undefined
        }
      })
    },
    announce
  })
}

it('reads no files of a project in a distro, or with a worktree in one, on Windows', async () => {
  const distro = '\\\\wsl.localhost\\Ubuntu\\home\\me'
  const worktreesByRepoPath = {
    [`${distro}\\app`]: [`${distro}\\app`],
    'C:\\mixed': ['C:\\mixed', `${distro}\\mixed-feature`],
    'C:\\plain': ['C:\\plain']
  }
  const stop = installFor(worktreesByRepoPath)

  for (const path of Object.keys(worktreesByRepoPath)) {
    notifyWorktreeActivity(`${path}::${path}`)
  }
  await vi.advanceTimersByTimeAsync(10_000)
  stop()

  expect(read.mock.calls).toEqual([['C:\\plain']])
})

it('announces a change whose only signal came right after a check', async () => {
  const announced: string[] = []
  const stop = installFor({ 'C:\\plain': ['C:\\plain'] }, (repoId) => announced.push(repoId))
  read.mockResolvedValueOnce({ fingerprint: 'listed' })
  notifyWorktreeActivity('C:\\plain::C:\\plain')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(announced).toEqual([])

  notifyWorktreeActivity('C:\\plain::C:\\plain')
  await vi.advanceTimersByTimeAsync(10_000)
  stop()

  expect(announced).toEqual(['C:\\plain'])
})

it('announces one change when a head patch cleared the listed fingerprint', async () => {
  const announced: string[] = []
  const stop = installFor({ 'C:\\plain': ['C:\\plain'] }, (repoId) => announced.push(repoId), null)
  notifyWorktreeActivity('C:\\plain::C:\\plain')
  await vi.advanceTimersByTimeAsync(1_000)
  notifyWorktreeActivity('C:\\plain::C:\\plain')
  await vi.advanceTimersByTimeAsync(10_000)
  stop()

  expect(announced).toEqual(['C:\\plain'])
})
