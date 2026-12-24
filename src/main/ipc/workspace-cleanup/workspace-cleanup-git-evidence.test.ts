import { beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import { readWorkspaceCleanupGitEvidence } from './workspace-cleanup-git-evidence'
import { createWorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'

const getStatusMock = vi.fn()
const readWorktreeAtRiskLocalFilesMock = vi.fn()
const gitExecFileAsyncMock = vi.fn()

vi.mock('../../git/source-control/status/status-read', () => ({
  getStatus: (...args: unknown[]) => getStatusMock(...args)
}))

vi.mock('../../git/worktrees/removal/worktree-at-risk-local-files', () => ({
  readWorktreeAtRiskLocalFiles: (...args: unknown[]) => readWorktreeAtRiskLocalFilesMock(...args)
}))

vi.mock('../../git/command-runner/git-exec-file', () => ({
  gitExecFileAsync: (...args: unknown[]) => gitExecFileAsyncMock(...args)
}))

vi.mock('../../git/worktrees/content-paths/worktree-shared-directories', () => ({
  getWorktreeSharedLinkPathsAsync: async () => []
}))

vi.mock('../../git/repository-git-cause', () => ({
  withRepositoryGitCause: <T>(_cwd: string, _options: unknown, _cause: unknown, fn: () => T) => fn()
}))

vi.mock('../../git/refs/resolution/local-branch-merge-proof', () => ({
  localBranchHasNoUnmergedChanges: async () => false
}))

const repo: Repo = {
  id: 'repo-wsl',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo',
  displayName: 'repo',
  badgeColor: '',
  addedAt: 0
}

const worktree: Worktree = {
  id: 'repo-wsl::wt',
  repoId: repo.id,
  path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt',
  head: '1111111111111111111111111111111111111111',
  branch: 'refs/heads/feature',
  baseRef: 'origin/main',
  isBare: false,
  isMainWorktree: false,
  displayName: 'feature',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

beforeEach(() => {
  vi.clearAllMocks()
  getStatusMock.mockResolvedValue({
    branch: 'feature',
    entries: [],
    didHitLimit: false,
    upstreamStatus: { hasUpstream: false, ahead: 0, behind: 0 }
  })
  readWorktreeAtRiskLocalFilesMock.mockResolvedValue({
    count: 0,
    samplePaths: [],
    complete: true
  })
  gitExecFileAsyncMock.mockImplementation(async (argv: string[]) => {
    if (argv[0] === 'rev-parse') {
      return { stdout: '1111111111111111111111111111111111111111\n' }
    }
    if (argv[0] === 'rev-list' && argv.includes('--remotes')) {
      return { stdout: '0\n' }
    }
    if (argv[0] === 'rev-list') {
      return { stdout: '1\n' }
    }
    return { stdout: '' }
  })
})

it('forwards localGitOptions.wslDistro to status, at-risk files, and unpushed commit git reads', async () => {
  const localGitOptions = { wslDistro: 'Ubuntu' }
  const repoRefs = createWorkspaceCleanupRepoRefs(repo)

  await readWorkspaceCleanupGitEvidence(
    worktree,
    repo,
    { kind: 'local', hostId: 'local' },
    {},
    repoRefs,
    undefined,
    null,
    undefined,
    localGitOptions
  )

  expect(getStatusMock).toHaveBeenCalledWith(
    worktree.path,
    expect.objectContaining({ wslDistro: 'Ubuntu' })
  )
  expect(readWorktreeAtRiskLocalFilesMock).toHaveBeenCalledWith(
    expect.objectContaining({
      gitOptions: expect.objectContaining({ wslDistro: 'Ubuntu' })
    })
  )
  expect(gitExecFileAsyncMock).toHaveBeenCalledWith(
    ['rev-list', '--count', 'HEAD', '--not', '--remotes'],
    expect.objectContaining({ wslDistro: 'Ubuntu' })
  )
})
