import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getRemoteFileUrl } from './repo-remote-queries'

describe('getRemoteFileUrl for slashed branches with unpushed commits (real Git)', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    vi.unstubAllEnvs()
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function createRepo(remoteUrl: string, branch = 'feature/x', tracked = true) {
    const root = mkdtempSync(join(tmpdir(), 'orca-remote-file-target-'))
    tempPaths.push(root)
    const repoPath = join(root, 'repo')
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-gitconfig'))
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: repoPath, encoding: 'utf8' }).trim()
    execFileSync('git', ['init', '-q', '-b', branch, repoPath])
    git('config', 'user.name', 'Orca Test')
    git('config', 'user.email', 'orca@example.com')
    git('remote', 'add', 'origin', remoteUrl)
    writeFileSync(join(repoPath, 'file.ts'), 'one\n')
    git('add', 'file.ts')
    git('commit', '-q', '-m', 'pushed')
    const pushedSha = git('rev-parse', 'HEAD')
    if (tracked) {
      git('update-ref', `refs/remotes/origin/${branch}`, pushedSha)
    }
    git('config', `branch.${branch}.remote`, 'origin')
    git('config', `branch.${branch}.merge`, `refs/heads/${branch}`)
    writeFileSync(join(repoPath, 'file.ts'), 'two\n')
    git('commit', '-q', '-am', 'unpushed')
    return { repoPath, pushedSha, git }
  }

  it('links Bitbucket to the pushed tracking commit because /src/ splits branch slashes', async () => {
    const { repoPath, pushedSha } = createRepo('git@bitbucket.org:team/repo.git')

    await expect(getRemoteFileUrl(repoPath, 'file.ts', 1)).resolves.toBe(
      `https://bitbucket.org/team/repo/src/${pushedSha}/file.ts?at=feature%2Fx#file.ts-1`
    )
  })

  it('links Bitbucket to the pushed commit of a slashed default branch', async () => {
    const { repoPath, pushedSha, git } = createRepo('git@bitbucket.org:team/repo.git')
    git('checkout', '-q', '--detach')
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/feature/x')

    await expect(getRemoteFileUrl(repoPath, 'file.ts', 1)).resolves.toBe(
      `https://bitbucket.org/team/repo/src/${pushedSha}/file.ts?at=feature%2Fx#file.ts-1`
    )
  })

  it('keeps linking an unslashed Bitbucket branch by name', async () => {
    const { repoPath } = createRepo('git@bitbucket.org:team/repo.git', 'topic')

    await expect(getRemoteFileUrl(repoPath, 'file.ts', 1)).resolves.toBe(
      'https://bitbucket.org/team/repo/src/topic/file.ts#file.ts-1'
    )
  })

  it('keeps the default-branch link when a slashed Bitbucket branch has no tracking ref', async () => {
    const { repoPath, pushedSha, git } = createRepo(
      'git@bitbucket.org:team/repo.git',
      'feature/x',
      false
    )
    git('update-ref', 'refs/remotes/origin/main', pushedSha)

    await expect(getRemoteFileUrl(repoPath, 'file.ts', 1)).resolves.toBe(
      'https://bitbucket.org/team/repo/src/main/file.ts#file.ts-1'
    )
  })

  it.each([
    ['git@github.com:team/repo.git', 'https://github.com/team/repo/blob/feature%2Fx/file.ts#L1'],
    ['git@gitlab.com:team/repo.git', 'https://gitlab.com/team/repo/-/blob/feature%2Fx/file.ts#L1']
  ])('keeps the branch name for %s', async (remoteUrl, expected) => {
    const { repoPath } = createRepo(remoteUrl)

    await expect(getRemoteFileUrl(repoPath, 'file.ts', 1)).resolves.toBe(expected)
  })

  it('keeps a tracked branch whose name ends in a non-ASCII character', async () => {
    const { repoPath, pushedSha, git } = createRepo('git@github.com:team/repo.git', 'feature/登录')
    git('update-ref', 'refs/remotes/origin/main', pushedSha)

    // Why: Git's [x] wildcard matches one byte, so it never matched a multibyte last character.
    await expect(getRemoteFileUrl(repoPath, 'file.ts', 1)).resolves.toBe(
      'https://github.com/team/repo/blob/feature%2F%E7%99%BB%E5%BD%95/file.ts#L1'
    )
  })

  it.skipIf(process.platform === 'win32')(
    'links a POSIX file whose name has a backslash to that file, not a folder',
    async () => {
      const { repoPath } = createRepo('git@github.com:team/repo.git', 'topic')

      await expect(getRemoteFileUrl(repoPath, 'docs\\guide.ts', 1)).resolves.toBe(
        'https://github.com/team/repo/blob/topic/docs%5Cguide.ts#L1'
      )
    }
  )
})
