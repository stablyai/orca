import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as OrcaRebaseReflog from './orca-rebase-reflog'
import { gitPullRebaseFromBase } from './remote-rebase'

// Lets a case act as another Git that replaces the paused run right after the reflog proof passed.
const afterReflogProof = vi.hoisted(() => {
  const state: { run: (() => void) | null } = { run: null }
  return state
})
vi.mock('./orca-rebase-reflog', async (importOriginal) => {
  const actual = await importOriginal<typeof OrcaRebaseReflog>()
  return {
    ...actual,
    headMovedOnlyByRebaseRun: async (
      ...args: Parameters<typeof actual.headMovedOnlyByRebaseRun>
    ) => {
      const proven = await actual.headMovedOnlyByRebaseRun(...args)
      afterReflogProof.run?.()
      return proven
    }
  }
})

describe('gitPullRebaseFromBase against a real remote', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    afterReflogProof.run = null
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  /** feature is published; main gains an edit, conflicting with feature's app.txt when asked. */
  function createPublishedFeatureBehindOrigin(conflicting: boolean) {
    const root = mkdtempSync(join(tmpdir(), 'orca-rebase-provenance-'))
    tempPaths.push(root)
    const remotePath = join(root, 'remote.git')
    const repoPath = join(root, 'repo')
    execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', remotePath])
    execFileSync('git', ['init', '--quiet', '-b', 'main', repoPath])
    const git = (...args: string[]): string =>
      execFileSync('git', args, {
        cwd: repoPath,
        encoding: 'utf8',
        env: { ...process.env, GIT_EDITOR: 'true' },
        stdio: ['ignore', 'pipe', 'pipe']
      })
    const write = (file: string, text: string) => writeFileSync(join(repoPath, file), text)
    git('config', 'user.name', 'Orca Test')
    git('config', 'user.email', 'orca@example.test')
    git('config', 'commit.gpgSign', 'false')
    git('config', 'core.hooksPath', '.git/no-hooks')
    git('remote', 'add', 'origin', remotePath)
    write('app.txt', 'base\n')
    write('notes.txt', 'base\n')
    git('add', '.')
    git('commit', '--quiet', '-m', 'base')
    git('push', '--quiet', '-u', 'origin', 'main')
    git('checkout', '--quiet', '-b', 'feature')
    write('app.txt', 'feature\n')
    git('commit', '--quiet', '-am', 'feature')
    git('push', '--quiet', '-u', 'origin', 'feature')
    git('checkout', '--quiet', 'main')
    write(conflicting ? 'app.txt' : 'notes.txt', 'main\n')
    git('commit', '--quiet', '-am', 'main edit')
    git('push', '--quiet', 'origin', 'main')
    git('checkout', '--quiet', 'feature')
    return { repoPath, git, write }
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
    return { upstreamPath, upstreamGit }
  }

  it('reports the integrated upstream tip and resulting HEAD when the rebase lands in one go', async () => {
    const { repoPath, git } = createPublishedFeatureBehindOrigin(false)
    const upstreamTip = git('rev-parse', 'origin/feature').trim()

    const result = await gitPullRebaseFromBase(repoPath, 'origin/main')
    expect(result).toEqual({
      autostashConflict: false,
      integratedUpstreamOid: upstreamTip,
      headOid: git('rev-parse', 'HEAD').trim()
    })
  })

  it('gives no proof when the upstream has a collaborator commit the branch lacks', async () => {
    const { repoPath, git, write } = createPublishedFeatureBehindOrigin(false)
    git('checkout', '--quiet', '-b', 'collaborator', 'origin/feature')
    write('collab.txt', 'collaborator\n')
    git('add', 'collab.txt')
    git('commit', '--quiet', '-m', 'collaborator')
    git('push', '--quiet', 'origin', 'collaborator:feature')
    git('checkout', '--quiet', 'feature')
    git('fetch', '--quiet', 'origin')

    const result = await gitPullRebaseFromBase(repoPath, 'origin/main')
    expect(result.integratedUpstreamOid).toBeUndefined()
    expect(result.headOid).toBeUndefined()
  })

  it('replays only new commits when the base merged and later reverted the earlier ones', async () => {
    const { repoPath, git, write } = createPublishedFeatureBehindOrigin(false)
    write('next.txt', 'next\n')
    git('add', 'next.txt')
    git('commit', '--quiet', '-m', 'feature next')
    const { upstreamGit } = cloneUpstreamMain(repoPath, git)
    upstreamGit('merge', '--quiet', '--no-ff', '-m', 'merge feature', 'origin/feature')
    upstreamGit('revert', '--no-edit', '-m', '1', 'HEAD')
    upstreamGit('push', '--quiet', 'origin', 'main')

    await gitPullRebaseFromBase(repoPath, 'origin/main')
    expect(git('log', '--format=%s', 'origin/main..HEAD')).toBe('feature next\n')
    expect(git('show', 'HEAD:app.txt')).toBe('base\n')
  })

  it('stops in a conflict when a commit differs from an upstream one only in whitespace', async () => {
    const { repoPath, git } = createPublishedFeatureBehindOrigin(false)
    const localHead = git('rev-parse', 'HEAD')
    const { upstreamPath, upstreamGit } = cloneUpstreamMain(repoPath, git)
    writeFileSync(join(upstreamPath, 'app.txt'), 'fea ture\n')
    upstreamGit('commit', '--quiet', '-am', 'upstream fea ture')
    upstreamGit('push', '--quiet', 'origin', 'main')

    await expect(gitPullRebaseFromBase(repoPath, 'origin/main')).rejects.toThrow()
    expect(git('rev-parse', 'REBASE_HEAD')).toBe(localHead)
    const conflicted = readFileSync(join(repoPath, 'app.txt'), 'utf8')
    expect(conflicted).toContain('feature\n')
    expect(conflicted).toContain('fea ture\n')
  })

  it.each([
    ['the base starts tracking', 'base'],
    ['its own commits add and later remove', 'own commits'],
    ['its own commits add and later untrack unchanged', 'untracked']
  ])('refuses before replacing an ignored local file that %s', async (_name, addedBy) => {
    const { repoPath, git, write } = createPublishedFeatureBehindOrigin(false)
    if (addedBy === 'base') {
      const { upstreamPath, upstreamGit } = cloneUpstreamMain(repoPath, git)
      writeFileSync(join(upstreamPath, '.env'), 'team\n')
      upstreamGit('add', '.env')
      upstreamGit('commit', '--quiet', '-m', 'track .env')
      upstreamGit('push', '--quiet', 'origin', 'main')
    } else {
      write('.env', addedBy === 'untracked' ? 'mine\n' : 'old\n')
      git('add', '.env')
      git('commit', '--quiet', '-m', 'add .env')
      git('rm', '--quiet', '.env')
      git('commit', '--quiet', '-m', 'remove .env')
    }
    write('.git/info/exclude', '.env\n')
    write('.env', 'mine\n')
    const head = git('rev-parse', 'HEAD')

    await expect(gitPullRebaseFromBase(repoPath, 'origin/main')).rejects.toThrow(
      'Pull would overwrite untracked files (.env).'
    )
    expect(readFileSync(join(repoPath, '.env'), 'utf8')).toBe('mine\n')
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(git('branch', '--show-current')).toBe('feature\n')
    expect(git('status', '--porcelain')).toBe('')
  })
})
