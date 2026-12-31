// Perf contract (#52025): repeated `readRemoteUrl`, `getRemoteUrl`, and `resolveOriginWithStandIn` polls
// previously spawned uncached `git remote get-url` and `git remote -v` processes on every call even
// when `.git/config` was unchanged.
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitRunner from '../command-runner/git-exec-file'
import { _resetRemoteNameListingCache, listCachedRemoteNames } from './remote-name-listing'
import { readRemoteUrl } from './remote-url-probe'
import { readCachedRemoteVerbose } from './remote-verbose-cache'
import { getRemoteUrl } from './repo-remote-queries'
import { isTaskRepositoryIneligible } from './task-repository-eligibility'
import { getTrackedUpstreamBranch } from '../../github/client/lookup/tracked-upstream-branch'
import { getOriginGitHubApiRepository } from '../../github/repositories/github-api-repository-remote-probe'

const roots: string[] = []

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe']
  }).trim()
}

async function createRepo(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-remote-url-probe-perf-')))
  roots.push(root)
  const repoPath = join(root, 'repo')
  execFileSync('git', ['init', '--quiet', repoPath])
  return repoPath
}

// The same repository is reported with either Windows separator (#48150) or a trailing separator.
const alternatePath = (repoPath: string): string =>
  process.platform === 'win32' ? repoPath.replaceAll('\\', '/') : `${repoPath}/`

function spyRemoteSpawns(): {
  getUrlCount: () => number
  remoteVerboseCount: () => number
  remoteNameCount: () => number
} {
  const original = gitRunner.gitExecFileAsync
  let getUrlCount = 0
  let remoteVerboseCount = 0
  let remoteNameCount = 0
  vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation(async (args, options) => {
    if (args[0] === 'remote' && args[1] === 'get-url') {
      getUrlCount += 1
    }
    if (args[0] === 'remote' && args[1] === '-v') {
      remoteVerboseCount += 1
    }
    if (args[0] === 'remote' && args.length === 1) {
      remoteNameCount += 1
    }
    return original(args, options)
  })
  return {
    getUrlCount: () => getUrlCount,
    remoteVerboseCount: () => remoteVerboseCount,
    remoteNameCount: () => remoteNameCount
  }
}

beforeEach(() => {
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(tmpdir(), `orca-no-global-gitconfig-${process.pid}`))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.useFakeTimers({ shouldAdvanceTime: true })
  _resetRemoteNameListingCache()
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

describe('signed remote URL and stand-in probe caching', () => {
  it('reuses signed remote URL across repeated and concurrent reads and invalidates on config edit', async () => {
    const repoPath = await createRepo()
    git(repoPath, ['remote', 'add', 'origin', 'https://github.com/stablyai/orca.git'])

    const spawns = spyRemoteSpawns()

    const [a, b, c] = await Promise.all([
      readRemoteUrl({ repoPath }, 'origin'),
      readRemoteUrl({ repoPath: alternatePath(repoPath) }, 'origin'),
      getRemoteUrl(repoPath)
    ])
    expect(a?.trim()).toBe('https://github.com/stablyai/orca.git')
    expect(b?.trim()).toBe('https://github.com/stablyai/orca.git')
    expect(c).toBe('https://github.com/stablyai/orca.git')

    const d = await readRemoteUrl({ repoPath: alternatePath(repoPath) }, 'origin')
    expect(d?.trim()).toBe('https://github.com/stablyai/orca.git')
    expect(spawns.getUrlCount()).toBe(1)

    git(repoPath, ['remote', 'set-url', 'origin', 'https://github.com/stablyai/orca-next.git'])
    const updated = await getRemoteUrl(repoPath)
    expect(updated).toBe('https://github.com/stablyai/orca-next.git')
    expect(spawns.getUrlCount()).toBe(2)
  })

  it('does not join an in-flight remote URL probe started under an older config signature', async () => {
    const repoPath = await createRepo()
    git(repoPath, ['remote', 'add', 'origin', 'https://github.com/stablyai/orca-old.git'])

    const original = gitRunner.gitExecFileAsync
    const firstStarted = Promise.withResolvers<void>()
    const releaseFirst = Promise.withResolvers<void>()
    let calls = 0
    vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation(async (args, options) => {
      if (args[0] === 'remote' && args[1] === 'get-url') {
        calls += 1
        if (calls === 1) {
          const result = await original(args, options)
          firstStarted.resolve()
          await releaseFirst.promise
          return result
        }
      }
      return original(args, options)
    })

    const firstRead = readRemoteUrl({ repoPath }, 'origin')
    let secondRead: Promise<string | null>
    try {
      await Promise.race([firstStarted.promise, firstRead])
      git(repoPath, ['remote', 'set-url', 'origin', 'https://github.com/stablyai/orca-new.git'])
      secondRead = readRemoteUrl({ repoPath }, 'origin')
    } finally {
      releaseFirst.resolve()
    }

    const [firstUrl, secondUrl] = await Promise.all([firstRead, secondRead])
    expect(firstUrl?.trim()).toBe('https://github.com/stablyai/orca-old.git')
    expect(secondUrl?.trim()).toBe('https://github.com/stablyai/orca-new.git')
    expect(calls).toBe(2)
  })

  it('spawns zero git processes on a confirmed non-git folder and recovers immediately after git init', async () => {
    const plainDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-non-git-dir-perf-')))
    roots.push(plainDir)

    let totalSpawns = 0
    const original = gitRunner.gitExecFileAsync
    vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation(async (args, options) => {
      totalSpawns += 1
      return original(args, options)
    })

    await expect(listCachedRemoteNames(plainDir, null)).resolves.toBeNull()
    await expect(readRemoteUrl({ repoPath: plainDir }, 'origin')).rejects.toThrow(
      /not a git repository/i
    )
    await expect(readCachedRemoteVerbose(plainDir)).rejects.toThrow(/not a git repository/i)
    await expect(getTrackedUpstreamBranch(plainDir, 'main')).resolves.toBeNull()
    expect(totalSpawns).toBe(0)

    const [originRepo, remoteUrl, remoteNames, ineligible, upstream] = await Promise.all([
      getOriginGitHubApiRepository(plainDir),
      getRemoteUrl(plainDir),
      listCachedRemoteNames(plainDir, null),
      isTaskRepositoryIneligible(plainDir, 'github'),
      getTrackedUpstreamBranch(plainDir, 'main')
    ])
    expect(originRepo).toBeNull()
    expect(remoteUrl).toBeNull()
    expect(remoteNames).toBeNull()
    expect(ineligible).toBe(false)
    expect(upstream).toBeNull()
    expect(totalSpawns).toBe(0)

    execFileSync('git', ['init', '--quiet', plainDir])
    git(plainDir, ['remote', 'add', 'origin', 'https://github.com/stablyai/orca.git'])
    await expect(readRemoteUrl({ repoPath: plainDir }, 'origin')).resolves.toBe(
      'https://github.com/stablyai/orca.git\n'
    )
    expect(totalSpawns).toBeGreaterThan(0)
  })

  it.skipIf(process.platform === 'win32')(
    'still asks Git about a repository whose HEAD is a symlink to an unborn branch',
    async () => {
      const repoPath = await createRepo()
      git(repoPath, ['remote', 'add', 'origin', 'https://github.com/stablyai/orca.git'])
      await rm(join(repoPath, '.git', 'HEAD'))
      await symlink('refs/heads/unborn', join(repoPath, '.git', 'HEAD'))

      await expect(readRemoteUrl({ repoPath }, 'origin')).resolves.toBe(
        'https://github.com/stablyai/orca.git\n'
      )
      await expect(listCachedRemoteNames(repoPath, null)).resolves.toEqual(['origin'])
    }
  )
})
