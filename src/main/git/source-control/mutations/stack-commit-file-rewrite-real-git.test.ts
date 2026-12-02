import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { detectConflictOperation } from './git-conflict-operation'
import { getStackCommitEditability } from './stack-commit-editability'
import { rewriteStackCommitFile } from './stack-commit-file-rewrite'

describe('rewriteStackCommitFile against real git', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  /** main: base. feature: c1 (dir/a.txt line 1), c2 (b.txt, branch `stacked`), c3 (dir/a.txt line 5). */
  function createStackRepo() {
    const repoPath = mkdtempSync(join(tmpdir(), 'orca-stack-rewrite-'))
    tempPaths.push(repoPath)
    const git = (...args: string[]): string =>
      execFileSync('git', args, {
        cwd: repoPath,
        encoding: 'utf8',
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: repoPath },
        stdio: ['ignore', 'pipe', 'pipe']
      }).trim()
    const write = (file: string, text: string) => writeFileSync(join(repoPath, file), text)
    git('init', '--quiet', '-b', 'main')
    git('config', 'user.name', 'Orca Test')
    git('config', 'user.email', 'orca@example.test')
    git('config', 'commit.gpgSign', 'false')
    git('config', 'core.hooksPath', '.git/no-hooks')
    mkdirSync(join(repoPath, 'dir'))
    write('dir/a.txt', 'line 1\nline 2\nline 3\nline 4\nline 5\n')
    write('b.txt', 'b\n')
    write('c.txt', 'c\n')
    git('add', '.')
    git('commit', '--quiet', '-m', 'base')
    const base = git('rev-parse', 'HEAD')
    git('checkout', '--quiet', '-b', 'feature')
    write('dir/a.txt', 'one\nline 2\nline 3\nline 4\nline 5\n')
    git('commit', '--quiet', '-am', 'c1 subject\n\nc1 body', '--date=2001-02-03T04:05:06Z')
    const c1 = git('rev-parse', 'HEAD')
    write('b.txt', 'b2\n')
    git('commit', '--quiet', '-am', 'c2')
    git('branch', 'stacked')
    write('dir/a.txt', 'one\nline 2\nline 3\nline 4\nfive\n')
    git('commit', '--quiet', '-am', 'c3')
    return { repoPath, git, write, base, c1 }
  }

  it('replaces the file in the commit, replays later commits, moves stacked branches and keeps local edits', async () => {
    const { repoPath, git, write, base, c1 } = createStackRepo()
    const oldC2 = git('rev-parse', 'stacked')
    write('c.txt', 'uncommitted\n')

    await expect(
      getStackCommitEditability(repoPath, { commitOid: base, filePath: 'b.txt', baseOid: base })
    ).resolves.toEqual({ editable: false, reason: 'not-in-stack' })
    await expect(
      getStackCommitEditability(repoPath, { commitOid: c1, filePath: 'dir/a.txt', baseOid: base })
    ).resolves.toEqual({ editable: true, pushed: false })

    const result = await rewriteStackCommitFile(repoPath, {
      commitOid: c1,
      filePath: 'dir/a.txt',
      baseOid: base,
      content: 'one\nTWO\nline 3\nline 4\nline 5\n'
    })

    expect(result.status).toBe('rewritten')
    if (result.status !== 'rewritten') {
      return
    }
    expect(git('show', `${result.commitOid}:dir/a.txt`)).toBe('one\nTWO\nline 3\nline 4\nline 5')
    expect(
      git('log', '-1', '--format=%B%n%an <%ae> %ad', '--date=iso-strict', result.commitOid)
    ).toBe(git('log', '-1', '--format=%B%n%an <%ae> %ad', '--date=iso-strict', c1))
    expect(git('rev-parse', `${result.commitOid}^`)).toBe(base)
    expect(git('log', '--format=%s', `${base}..HEAD`).split('\n')).toEqual([
      'c3',
      'c2',
      'c1 subject'
    ])
    expect(readFileSync(join(repoPath, 'dir/a.txt'), 'utf8')).toBe(
      'one\nTWO\nline 3\nline 4\nfive\n'
    )
    expect(readFileSync(join(repoPath, 'c.txt'), 'utf8')).toBe('uncommitted\n')
    expect(Object.keys(result.rewrittenCommits)).toHaveLength(3)
    expect(result.rewrittenCommits[oldC2]).toBe(git('rev-parse', 'HEAD^'))
    expect(git('rev-parse', 'stacked')).toBe(result.rewrittenCommits[oldC2])

    const head = git('rev-parse', 'HEAD')
    await expect(
      rewriteStackCommitFile(repoPath, {
        commitOid: result.commitOid,
        filePath: 'dir/a.txt',
        content: 'one\nTWO\nline 3\nline 4\nline 5\n'
      })
    ).resolves.toEqual({ status: 'unchanged' })
    expect(git('rev-parse', 'HEAD')).toBe(head)
  })

  it('stops in a real rebase when a later commit conflicts with the edit', async () => {
    const { repoPath, base, c1 } = createStackRepo()

    const result = await rewriteStackCommitFile(repoPath, {
      commitOid: c1,
      filePath: 'dir/a.txt',
      baseOid: base,
      content: 'one\nline 2\nline 3\nline 4\nconflicting\n'
    })

    expect(result.status).toBe('conflicted')
    await expect(detectConflictOperation(repoPath)).resolves.toBe('rebase')
  })
})
