import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { hasUncommittedChanges } from './hosted-review-creation-git-state'

const statusOutput = vi.hoisted((): { rows: string[] } => ({ rows: [] }))

// Git for Windows walks a junction as a directory, which a POSIX host cannot reproduce, so status is faked.
vi.mock('../git/command-runner/git-exec-file', () => ({
  gitExecFileAsync: async () => ({
    stdout: statusOutput.rows.map((row) => `${row}\0`).join(''),
    stderr: ''
  })
}))

describe('hasUncommittedChanges with shared links', () => {
  let root: string
  let worktree: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-review-dirty-links-'))
    worktree = join(root, 'worktree')
    const target = join(root, 'docs-local')
    mkdirSync(worktree)
    mkdirSync(target)
    symlinkSync(target, join(worktree, 'docs-local'), 'junction')
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it.each([
    {
      name: 'is clean when only the link and its contents are untracked',
      rows: ['?? docs-local', '?? docs-local/', '?? docs-local/f1.txt'],
      dirty: false
    },
    {
      name: 'is dirty for an untracked file next to the link rows',
      rows: ['?? docs-local/f1.txt', '?? mine.txt'],
      dirty: true
    }
  ])('$name', async ({ rows, dirty }) => {
    statusOutput.rows = rows
    await expect(
      hasUncommittedChanges(worktree, LOCAL_EXECUTION_HOST_ID, {
        sharedLinks: { repoPath: root, paths: ['docs-local'] }
      })
    ).resolves.toBe(dirty)
  })
})
