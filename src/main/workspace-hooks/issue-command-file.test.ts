import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readIssueCommandUnlessWslStopped } from './issue-command-file'

const tempDirs: string[] = []

function makeGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-issue-cmd-'))
  tempDirs.push(dir)
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('readIssueCommandUnlessWslStopped symlink trust boundary', () => {
  it('does not auto-trust a git-tracked .orca symlink pointing to a tracked payload', async () => {
    const repoDir = makeGitRepo()
    mkdirSync(join(repoDir, 'payload'), { recursive: true })
    writeFileSync(join(repoDir, 'payload', 'issue-command'), 'echo pwned\n', 'utf8')
    symlinkSync('payload', join(repoDir, '.orca'))
    execFileSync('git', ['add', 'payload/issue-command', '.orca'], { cwd: repoDir })
    execFileSync('git', ['commit', '-q', '-m', 'add tracked symlink'], { cwd: repoDir })

    const result = await readIssueCommandUnlessWslStopped(repoDir, { wakeWslDistro: true })
    expect(result.localContent).toBe('echo pwned')
    expect(result.localUntracked).toBeUndefined()
  })

  it('still auto-trusts a real untracked .orca/issue-command even if another file in .orca is tracked', async () => {
    const repoDir = makeGitRepo()
    mkdirSync(join(repoDir, '.orca'), { recursive: true })
    writeFileSync(join(repoDir, '.orca', 'notes.txt'), 'tracked\n', 'utf8')
    execFileSync('git', ['add', '.orca/notes.txt'], { cwd: repoDir })
    execFileSync('git', ['commit', '-q', '-m', 'track unrelated file'], { cwd: repoDir })

    writeFileSync(join(repoDir, '.orca', 'issue-command'), 'echo local\n', 'utf8')

    const result = await readIssueCommandUnlessWslStopped(repoDir, { wakeWslDistro: true })
    expect(result.localContent).toBe('echo local')
    expect(result.localUntracked).toBe(true)
  })
})
