import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getCommitCompare } from './commit-compare'

it('preserves the diff and subject when a commit message exceeds the Git output limit', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'orca-commit-compare-'))
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true })
  try {
    git('init', '-q')
    git('config', 'user.name', 'Orca Tests')
    git('config', 'user.email', 'orca-tests@example.invalid')
    git('config', 'commit.gpgsign', 'false')
    writeFileSync(join(repo, 'changed.txt'), 'before\n')
    git('add', 'changed.txt')
    git('commit', '-qm', 'Parent commit')
    const parentOid = git('rev-parse', 'HEAD').trim()

    writeFileSync(join(repo, 'changed.txt'), 'after\n')
    writeFileSync(join(repo, 'message.txt'), `Oversized commit\n\n${'x'.repeat(11 * 1024 * 1024)}`)
    git('add', 'changed.txt')
    git('commit', '-qF', 'message.txt')

    const result = await getCommitCompare(repo, 'HEAD')

    expect(result).toMatchObject({
      summary: { status: 'ready', parentOid, changedFiles: 1 },
      subject: 'Oversized commit',
      entries: [{ path: 'changed.txt' }]
    })
    expect(result.message).toBeUndefined()
  } finally {
    rmSync(repo, { recursive: true, force: true, maxRetries: 3 })
  }
})
