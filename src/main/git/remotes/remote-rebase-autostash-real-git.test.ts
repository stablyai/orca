import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { gitPullRebaseFromBase } from './remote-rebase'

describe('gitPullRebaseFromBase with rebase.autoStash', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function createDirtyFeatureBehindOrigin(dirtyFile: string, dirtyText: string) {
    const root = mkdtempSync(join(tmpdir(), 'orca-rebase-autostash-'))
    tempPaths.push(root)
    const remotePath = join(root, 'remote.git')
    const repoPath = join(root, 'repo')
    execFileSync('git', ['init', '--quiet', '--bare', remotePath])
    execFileSync('git', ['init', '--quiet', '-b', 'main', repoPath])
    const git = (...args: string[]): string =>
      execFileSync('git', args, {
        cwd: repoPath,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      })
    const write = (file: string, text: string) => writeFileSync(join(repoPath, file), text)
    git('config', 'user.name', 'Orca Test')
    git('config', 'user.email', 'orca@example.test')
    git('config', 'commit.gpgSign', 'false')
    git('config', 'core.hooksPath', '.git/no-hooks')
    git('config', 'rebase.autoStash', 'true')
    git('remote', 'add', 'origin', remotePath)
    write('a.txt', 'base\n')
    write('c.txt', 'base\n')
    git('add', '.')
    git('commit', '--quiet', '-m', 'base')
    git('push', '--quiet', '-u', 'origin', 'main')
    git('checkout', '--quiet', '-b', 'feature')
    write('a.txt', 'feature a\n')
    git('commit', '--quiet', '-am', 'feature a')
    git('checkout', '--quiet', 'main')
    write('c.txt', 'main c\n')
    git('commit', '--quiet', '-am', 'main c')
    git('push', '--quiet', 'origin', 'main')
    git('checkout', '--quiet', 'feature')
    write(dirtyFile, dirtyText)
    return { repoPath, git }
  }

  // A separate clone, because a push from the feature repo would also move its origin/main.
  function cloneUpstreamMain(repoPath: string, git: (...args: string[]) => string) {
    const upstreamPath = join(repoPath, '..', 'upstream')
    git('clone', '--quiet', git('remote', 'get-url', 'origin').trim(), upstreamPath)
    const upstreamGit = (...args: string[]) => git('-C', upstreamPath, ...args)
    upstreamGit('config', 'user.name', 'Orca Test')
    upstreamGit('config', 'user.email', 'orca@example.test')
    upstreamGit('config', 'commit.gpgSign', 'false')
    upstreamGit('config', 'core.hooksPath', '.git/no-hooks')
    upstreamGit('checkout', '--quiet', '-B', 'main', 'origin/main')
    return { upstreamPath, upstreamGit }
  }

  it('reports an autostash that did not reapply even though the rebase landed', async () => {
    const { repoPath, git } = createDirtyFeatureBehindOrigin('c.txt', 'uncommitted c\n')

    await expect(gitPullRebaseFromBase(repoPath, 'origin/main')).resolves.toEqual({
      autostashConflict: true
    })
    expect(git('log', '-1', '--format=%s').trim()).toBe('feature a')
    expect(git('stash', 'list')).toContain('autostash')
  })

  it('reports a clean reapply as no autostash conflict', async () => {
    const { repoPath, git } = createDirtyFeatureBehindOrigin('a.txt', 'feature a\nplus local\n')

    await expect(gitPullRebaseFromBase(repoPath, 'origin/main')).resolves.toEqual({
      autostashConflict: false
    })
    expect(git('stash', 'list')).toBe('')
  })

  it('replays only new commits when the base merged and later reverted the earlier ones', async () => {
    const { repoPath, git } = createDirtyFeatureBehindOrigin('next.txt', 'next\n')
    git('add', 'next.txt')
    git('commit', '--quiet', '-m', 'feature next')
    git('push', '--quiet', 'origin', 'feature')
    const staleBase = git('rev-parse', 'origin/main')

    const { upstreamGit } = cloneUpstreamMain(repoPath, git)
    upstreamGit('merge', '--quiet', '--no-ff', '-m', 'merge feature a', 'origin/feature~1')
    upstreamGit('revert', '--no-edit', '-m', '1', 'HEAD')
    upstreamGit('push', '--quiet', 'origin', 'main')
    expect(git('rev-parse', 'origin/main')).toBe(staleBase)
    expect(git('ls-remote', 'origin', 'refs/heads/main')).not.toContain(staleBase.trim())

    await gitPullRebaseFromBase(repoPath, 'origin/main')
    expect(git('log', '--format=%s', 'origin/main..HEAD')).toBe('feature next\n')
    expect(git('show', 'HEAD:a.txt')).toBe('base\n')
  })

  it('stops in a conflict when a commit differs from an upstream one only in whitespace', async () => {
    const { repoPath, git } = createDirtyFeatureBehindOrigin('name.txt', 'name = "AB"\n')
    git('add', 'name.txt')
    git('commit', '--quiet', '-m', 'local AB')
    const localHead = git('rev-parse', 'HEAD')
    const { upstreamPath, upstreamGit } = cloneUpstreamMain(repoPath, git)
    writeFileSync(join(upstreamPath, 'name.txt'), 'name = "A B"\n')
    upstreamGit('add', 'name.txt')
    upstreamGit('commit', '--quiet', '-m', 'upstream A B')
    upstreamGit('push', '--quiet', 'origin', 'main')

    await expect(gitPullRebaseFromBase(repoPath, 'origin/main')).rejects.toThrow()
    expect(git('rev-parse', 'REBASE_HEAD')).toBe(localHead)
    const conflicted = readFileSync(join(repoPath, 'name.txt'), 'utf8')
    expect(conflicted).toContain('name = "AB"')
    expect(conflicted).toContain('name = "A B"')
  })
})
