import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listRemoteUrls } from './repo-remote-queries'

// TC-007-2/3 of plan DP-20261201-01: the remote list keeps `.git/config` order, strips credentials
// but keeps SSH's required `git@`, returns empty for a remote-less repository, and refuses an
// unreadable one instead of passing it off as having no remotes.

const roots: string[] = []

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
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(tmpdir(), `orca-no-global-gitconfig-${process.pid}`))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
})

afterEach(async () => {
  vi.unstubAllEnvs()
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

  it('TC-007-3 refuses a repository whose remote names cannot be read', async () => {
    const missing = join(tmpdir(), `orca-missing-repo-${process.pid}-${Date.now()}`)

    await expect(listRemoteUrls(missing)).rejects.toThrow('failed to list git remotes')
  })
})
