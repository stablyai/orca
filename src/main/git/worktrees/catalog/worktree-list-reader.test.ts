import { beforeEach, describe, expect, it, vi } from 'vitest'

const gitExecFileAsync = vi.hoisted(() => vi.fn())

vi.mock('../../command-runner/host-routing/git-capability-state', () => ({
  withLocalGitCapabilityCacheForExecution: (
    _target: unknown,
    run: (capabilities: unknown) => Promise<unknown>
  ) =>
    run({
      runWithFallback: (_key: string, primary: () => Promise<unknown>) => primary(),
      rememberUnsupported: vi.fn()
    })
}))

vi.mock('../../command-runner/git-exec-file', () => ({
  gitExecFileAsync
}))

import { readWorktreeList } from './worktree-list-reader'

const HEAD_OID = 'a'.repeat(40)

function porcelainZ(rows: readonly { path: string; branch: string }[]): string {
  return rows
    .map((row) => `worktree ${row.path}\0HEAD ${HEAD_OID}\0branch ${row.branch}\0\0`)
    .join('')
}

function mockGitResponses(
  rows: readonly { path: string; branch: string }[],
  revParse?: readonly [topLevel: string, commonDir: string, gitDir: string]
): void {
  const porcelain = porcelainZ(rows)
  gitExecFileAsync.mockImplementation(async (args: readonly string[]) => {
    if (args[0] === 'worktree') {
      return { stdout: porcelain, stderr: '' }
    }
    if (args[0] === 'rev-parse' && revParse) {
      return { stdout: `${revParse.join('\n')}\n`, stderr: '' }
    }
    throw new Error(`Unexpected git command: ${args.join(' ')}`)
  })
}

beforeEach(() => {
  gitExecFileAsync.mockReset()
})

describe('readWorktreeList separate-git-dir main worktree normalization', () => {
  it.each([
    [
      'Windows forward-slash /.git',
      'C:\\Users\\dev\\project',
      'C:/Users/dev/git-store',
      'C:/Users/dev/project',
      'C:/Users/dev/git-store/.git'
    ],
    [
      'Windows backslash trailing-slash uppercase .GIT',
      'C:\\Users\\dev\\project',
      'C:/Users/dev/git-store',
      'C:/Users/dev/project',
      'C:\\Users\\dev\\git-store\\.GIT\\'
    ],
    [
      'POSIX /.git',
      '/tmp/orca-separate/project',
      '/tmp/orca-separate/git-store',
      '/tmp/orca-separate/project',
      '/tmp/orca-separate/git-store/.git'
    ],
    [
      'WSL UNC repo with Linux /.git',
      '\\\\wsl.localhost\\Ubuntu\\home\\dev\\project',
      '/home/dev/git-store',
      '/home/dev/project',
      '/home/dev/git-store/.git'
    ]
  ] as const)(
    'replaces folded %s main row with toplevel',
    async (_label, repoPath, listedMainPath, topLevel, commonDir) => {
      mockGitResponses(
        [{ path: listedMainPath, branch: 'refs/heads/main' }],
        [topLevel, commonDir, commonDir]
      )

      const worktrees = await readWorktreeList(repoPath)

      expect(worktrees).toEqual([
        {
          path: topLevel,
          head: HEAD_OID,
          branch: 'refs/heads/main',
          isBare: false,
          isMainWorktree: true
        }
      ])
    }
  )

  it('keeps normalizing non-.git --separate-git-dir stores matching commonDir', async () => {
    mockGitResponses(
      [{ path: 'C:/Users/dev/git-store/custom-gitdir', branch: 'refs/heads/main' }],
      [
        'C:/Users/dev/project',
        'C:/Users/dev/git-store/custom-gitdir',
        'C:/Users/dev/git-store/custom-gitdir'
      ]
    )

    const worktrees = await readWorktreeList('C:\\Users\\dev\\project')

    expect(worktrees[0]?.path).toBe('C:/Users/dev/project')
  })

  it.each([
    [
      'non-segment .git suffix like repo.git',
      'C:\\Users\\dev\\project',
      'C:/Users/dev/git-store/repo',
      'C:/Users/dev/project',
      'C:/Users/dev/git-store/repo.git'
    ],
    [
      'uppercase .GIT on POSIX',
      '/tmp/orca-separate/project',
      '/tmp/orca-separate/git-store',
      '/tmp/orca-separate/project',
      '/tmp/orca-separate/git-store/.GIT'
    ],
    [
      'POSIX filesystem root /.git',
      '/tmp/orca-separate/project',
      '/',
      '/tmp/orca-separate/project',
      '/.git'
    ],
    [
      'Windows drive root C:/.git',
      'C:\\Users\\dev\\project',
      'C:/',
      'C:/Users/dev/project',
      'C:/.git'
    ],
    [
      'UNC share root //server/share/.git',
      '\\\\server\\share\\project',
      '//server/share',
      '//server/share/project',
      '//server/share/.git'
    ]
  ] as const)(
    'does not strip %s when matching main row against commonDir',
    async (_label, repoPath, listedMainPath, topLevel, commonDir) => {
      mockGitResponses(
        [{ path: listedMainPath, branch: 'refs/heads/main' }],
        [topLevel, commonDir, commonDir]
      )

      const worktrees = await readWorktreeList(repoPath)

      expect(worktrees[0]?.path).toBe(listedMainPath)
    }
  )

  it('does not overwrite the main row when called from a linked worktree', async () => {
    mockGitResponses(
      [
        { path: 'C:/Users/dev/git-store', branch: 'refs/heads/main' },
        { path: 'C:/Users/dev/wt-feature', branch: 'refs/heads/feature' }
      ],
      [
        'C:/Users/dev/wt-feature',
        'C:/Users/dev/git-store/.git',
        'C:/Users/dev/git-store/.git/worktrees/wt-feature'
      ]
    )

    const worktrees = await readWorktreeList('C:\\Users\\dev\\wt-feature')

    expect(worktrees.map((worktree) => worktree.path)).toEqual([
      'C:/Users/dev/git-store',
      'C:/Users/dev/wt-feature'
    ])
  })

  it('skips rev-parse when the main worktree path already matches repoPath', async () => {
    mockGitResponses([{ path: 'C:/Users/dev/project', branch: 'refs/heads/main' }])

    const worktrees = await readWorktreeList('C:\\Users\\dev\\project')

    expect(worktrees).toEqual([
      {
        path: 'C:/Users/dev/project',
        head: HEAD_OID,
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      }
    ])
    expect(gitExecFileAsync).toHaveBeenCalledTimes(1)
  })
})
