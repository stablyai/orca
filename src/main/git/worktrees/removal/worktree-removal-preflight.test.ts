import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as GitExecFile from '../../command-runner/git-exec-file'
import { classifyWorktreeForceDeleteReason } from '../../../../shared/worktree/removal/removal'
import { assertRegisteredLocalWorktreePreflight } from '../../../workspaces/removal/registered-worktree-removal-reads'
import { assertWorktreeCleanForRemoval } from './worktree-removal-preflight'

const statusOutput = vi.hoisted((): { rows: string[] } => ({ rows: [] }))

// Git for Windows walks a junction as a directory, which a POSIX host cannot reproduce, so only status is faked.
vi.mock('../../command-runner/git-exec-file', async (importOriginal) => {
  const actual = await importOriginal<typeof GitExecFile>()
  return {
    ...actual,
    gitExecFileAsync: async (...args: Parameters<typeof actual.gitExecFileAsync>) =>
      args[0].includes('status')
        ? { stdout: statusOutput.rows.map((row) => `${row}\0`).join(''), stderr: '' }
        : actual.gitExecFileAsync(...args)
  }
})

let worktree: string

beforeEach(() => {
  worktree = mkdtempSync(join(tmpdir(), 'orca-removal-preflight-'))
  execFileSync('git', ['init', '--quiet'], { cwd: worktree })
})

afterEach(() => {
  rmSync(worktree, { recursive: true, force: true })
})

describe('assertWorktreeCleanForRemoval with tolerated shared links', () => {
  it.each([
    {
      name: 'tolerates the link row and the rows inside the link',
      rows: ['?? docs-local', '?? docs-local/f1.txt', '?? docs-local/a/b.txt'],
      blocking: []
    },
    {
      name: 'still blocks on a real untracked file next to the link rows',
      rows: ['?? docs-local/f1.txt', '?? mine.txt'],
      blocking: ['?? mine.txt']
    },
    {
      name: 'keeps tracked moves and copies together even when an origin looks like an ignored link',
      rows: [
        'RM new.ts',
        '?? docs-local/old.ts',
        'C  copy.ts',
        'a.ts',
        '?? mine.txt',
        '?? docs-local'
      ],
      blocking: ['RM ?? docs-local/old.ts -> new.ts', 'C  a.ts -> copy.ts', '?? mine.txt']
    },
    {
      name: 'matches Windows separators and a leading slash in the tolerated path',
      rows: ['?? docs-local/f1.txt'],
      blocking: [],
      links: ['\\docs-local']
    }
  ])('$name', async ({ rows, blocking, links = ['docs-local'] }) => {
    statusOutput.rows = rows
    const check = assertWorktreeCleanForRemoval(worktree, false, { ignoredUntrackedPaths: links })
    await (blocking.length === 0
      ? expect(check).resolves.toBeUndefined()
      : expect(check).rejects.toMatchObject({ stdout: blocking.join('\n') }))
  })
})

it("stops a forced deletion when Git can't read the checkout, without claiming submodules", async () => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: worktree })
  git(
    '-c',
    'user.name=x',
    '-c',
    'user.email=x@example.invalid',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'a'
  )
  // Older Git's words for a broken link, which the preflight takes for an orphan it may delete; newer Git quotes the path.
  const checkout = join(realpathSync(worktree), 'not a git repository')
  git('worktree', 'add', '-q', '--detach', checkout)
  rmSync(join(worktree, '.git/worktrees/not-a-git-repository/HEAD'))

  const row = { path: checkout, head: '', branch: '', isBare: false, isMainWorktree: false }
  const error: unknown = await assertRegisteredLocalWorktreePreflight(
    worktree,
    checkout,
    row,
    true,
    {},
    false,
    [],
    false
  ).catch((reason: unknown) => reason)

  expect(error).toMatchObject({
    message: expect.stringMatching(
      /^Orca could not check .*deleted nothing\. .*not a git repository/
    )
  })
  expect(classifyWorktreeForceDeleteReason((error as Error).message)).toBeNull()
})
