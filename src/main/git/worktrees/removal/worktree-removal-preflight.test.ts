import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as GitExecFile from '../../command-runner/git-exec-file'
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
