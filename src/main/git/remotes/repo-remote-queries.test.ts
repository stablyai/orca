import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitRunner from '../command-runner/git-exec-file'
import { listRemoteUrls } from './repo-remote-queries'

// TC-007-2/3 of plan DP-20261201-01: the remote list keeps `.git/config` order, strips credentials
// but keeps SSH's required `git@`, returns empty for a remote-less repository, and refuses an
// unreadable one instead of passing it off as having no remotes.

const roots: string[] = []

/** Variables Git locates a repository through; an outer shell's values would point at another one. */
const REPOSITORY_LOCATION_ENV = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY'
] as const

let savedRepositoryLocationEnv: Record<string, string | undefined> = {}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe']
  }).trim()
}

async function createRepo(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-list-remote-urls-')))
  roots.push(root)
  const repoPath = join(root, 'repo')
  execFileSync('git', ['init', '--quiet', repoPath])
  return repoPath
}

beforeEach(() => {
  savedRepositoryLocationEnv = {}
  for (const name of REPOSITORY_LOCATION_ENV) {
    savedRepositoryLocationEnv[name] = process.env[name]
    delete process.env[name]
  }
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(tmpdir(), `orca-no-global-gitconfig-${process.pid}`))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const name of REPOSITORY_LOCATION_ENV) {
    const value = savedRepositoryLocationEnv[name]
    if (value === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = value
    }
  }
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

describe('listRemoteUrls', () => {
  it('TC-007-2 lists each remote in config order, stripping HTTPS credentials but keeping SSH git@', async () => {
    const repoPath = await createRepo()
    git(repoPath, ['remote', 'add', 'origin', 'https://user:secret@example.com/org/repo.git'])
    git(repoPath, ['remote', 'add', 'upstream', 'git@github.com:org/repo.git'])

    await expect(listRemoteUrls(repoPath)).resolves.toEqual([
      { name: 'origin', url: 'https://example.com/org/repo.git' },
      { name: 'upstream', url: 'git@github.com:org/repo.git' }
    ])
  })

  it('TC-007-2 returns an empty list for a repository without remotes', async () => {
    const repoPath = await createRepo()

    await expect(listRemoteUrls(repoPath)).resolves.toEqual([])
  })

  it('TC-007-2 keeps a newline inside a URL from becoming a second remote', async () => {
    const repoPath = await createRepo()
    // A value with an embedded newline must not turn its tail into a `remote.phantom.url` key.
    git(repoPath, ['config', 'remote.alpha.url', 'https://example.com/a\nremote.phantom.url=x'])
    git(repoPath, ['config', 'remote.beta.url', 'https://example.com/b'])

    await expect(listRemoteUrls(repoPath)).resolves.toEqual([
      { name: 'alpha', url: 'https://example.com/a\nremote.phantom.url=x' },
      { name: 'beta', url: 'https://example.com/b' }
    ])
  })

  it('TC-007-2 keeps a non-alphabetical config order', async () => {
    const repoPath = await createRepo()
    // Zeta is defined first; `git remote` would sort it after alpha and hide the difference.
    git(repoPath, ['remote', 'add', 'zeta', 'https://example.com/zeta.git'])
    git(repoPath, ['remote', 'add', 'alpha', 'https://example.com/alpha.git'])

    await expect(listRemoteUrls(repoPath)).resolves.toEqual([
      { name: 'zeta', url: 'https://example.com/zeta.git' },
      { name: 'alpha', url: 'https://example.com/alpha.git' }
    ])
  })

  it('TC-007-2 uses the first URL of a remote, as Git fetches it', async () => {
    const repoPath = await createRepo()
    // A remote may carry several URLs; fetch and `git remote get-url` use the first one.
    git(repoPath, ['config', '--add', 'remote.dup.url', 'https://example.com/first.git'])
    git(repoPath, ['config', '--add', 'remote.dup.url', 'https://example.com/second.git'])

    await expect(listRemoteUrls(repoPath)).resolves.toEqual([
      { name: 'dup', url: 'https://example.com/first.git' }
    ])
  })

  it('TC-007-2 reads only the repository config, never a global remote', async () => {
    const repoPath = await createRepo()
    git(repoPath, ['remote', 'add', 'origin', 'https://example.com/org/repo.git'])
    const configRoot = await mkdtemp(join(tmpdir(), 'orca-global-gitconfig-'))
    roots.push(configRoot)
    const globalConfig = join(configRoot, 'gitconfig')
    await writeFile(globalConfig, '[remote "global"]\n\turl = https://example.com/global.git\n')
    vi.stubEnv('GIT_CONFIG_GLOBAL', globalConfig)

    // Without --local, the global `remote.global.url` would join this repository's remotes.
    await expect(listRemoteUrls(repoPath)).resolves.toEqual([
      { name: 'origin', url: 'https://example.com/org/repo.git' }
    ])
  })

  it('TC-007-2 follows an include the repository config declares', async () => {
    const repoPath = await createRepo()
    const included = join(repoPath, '.git', 'included-remotes.config')
    await writeFile(included, '[remote "from-include"]\n\turl = https://example.com/include.git\n')
    git(repoPath, ['config', '--local', 'include.path', included])

    // A single-location read drops include.path unless --includes says otherwise.
    await expect(listRemoteUrls(repoPath)).resolves.toEqual([
      { name: 'from-include', url: 'https://example.com/include.git' }
    ])
  })

  it('TC-020-1 strips an HTTPS token whose password is empty', async () => {
    const repoPath = await createRepo()
    git(repoPath, ['remote', 'add', 'origin', 'https://TOKEN:@example.com/org/repo.git'])

    // Git's credential helper treats `TOKEN:` as a password; the worker must never see it.
    await expect(listRemoteUrls(repoPath)).resolves.toEqual([
      { name: 'origin', url: 'https://example.com/org/repo.git' }
    ])
  })

  it.each(['true', 'yes', 'on', '1'])(
    'TC-020-2 reads a remote defined only in config.worktree when extensions.worktreeConfig is %s',
    async (value) => {
      const repoPath = await createRepo()
      git(repoPath, ['config', 'extensions.worktreeConfig', value])
      git(repoPath, [
        'config',
        '--worktree',
        'remote.worktree-only.url',
        'https://example.com/wt.git'
      ])

      // Git itself enables worktree config for every true spelling; a literal `true` match misses three.
      await expect(listRemoteUrls(repoPath)).resolves.toContainEqual({
        name: 'worktree-only',
        url: 'https://example.com/wt.git'
      })
    }
  )

  it.each(['2', '-1'])(
    'TC-020-3 treats the non-zero integer %s as enabled, like Git',
    async (value) => {
      const repoPath = await createRepo()
      git(repoPath, ['config', 'extensions.worktreeConfig', 'true'])
      git(repoPath, [
        'config',
        '--worktree',
        'remote.worktree-only.url',
        'https://example.com/wt.git'
      ])
      git(repoPath, ['config', 'extensions.worktreeConfig', value])

      await expect(listRemoteUrls(repoPath)).resolves.toContainEqual({
        name: 'worktree-only',
        url: 'https://example.com/wt.git'
      })
    }
  )

  it('TC-020-4 treats an explicit empty value as disabled, like Git', async () => {
    const repoPath = await createRepo()
    git(repoPath, ['config', 'extensions.worktreeConfig', 'true'])
    git(repoPath, [
      'config',
      '--worktree',
      'remote.worktree-only.url',
      'https://example.com/wt.git'
    ])
    git(repoPath, ['config', 'extensions.worktreeConfig', ''])

    await expect(listRemoteUrls(repoPath)).resolves.not.toContainEqual(
      expect.objectContaining({ name: 'worktree-only' })
    )
  })

  it('resolves a relative config.worktree path with Git 2.25 arguments', async () => {
    const repoPath = await createRepo()
    git(repoPath, ['config', 'extensions.worktreeConfig', 'true'])
    git(repoPath, [
      'config',
      '--worktree',
      'remote.worktree-only.url',
      'https://example.com/wt.git'
    ])
    const run = vi.spyOn(gitRunner, 'gitExecFileAsync')
    try {
      await expect(listRemoteUrls(repoPath)).resolves.toContainEqual({
        name: 'worktree-only',
        url: 'https://example.com/wt.git'
      })
      expect(run).toHaveBeenCalledWith(
        ['rev-parse', '--git-path', 'config.worktree'],
        expect.objectContaining({ cwd: repoPath })
      )
    } finally {
      run.mockRestore()
    }
  })

  it('TC-020-5 keeps the local remotes when config.worktree does not exist yet', async () => {
    const repoPath = await createRepo()
    git(repoPath, ['remote', 'add', 'origin', 'https://example.com/org/repo.git'])
    git(repoPath, ['config', 'extensions.worktreeConfig', 'true'])

    // Git exits 128 for the worktree scope without the optional file; local remotes still answer.
    await expect(listRemoteUrls(repoPath)).resolves.toEqual([
      { name: 'origin', url: 'https://example.com/org/repo.git' }
    ])
  })

  it('TC-007-3 refuses a repository whose remote names cannot be read', async () => {
    const missing = join(tmpdir(), `orca-missing-repo-${process.pid}-${Date.now()}`)

    await expect(listRemoteUrls(missing)).rejects.toThrow('failed to list git remotes')
  })
})
