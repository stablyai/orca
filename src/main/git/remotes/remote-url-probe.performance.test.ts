// Perf contract (#52025): repeated `readRemoteUrl`, `getRemoteUrl`, and `resolveOriginWithStandIn` polls
// previously spawned uncached `git remote get-url` and `git remote -v` processes on every call even
// when `.git/config` was unchanged.
import { execFileSync } from 'node:child_process'
import { appendFile, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitRunner from '../command-runner/git-exec-file'
import { _resetRemoteNameListingCache, listCachedRemoteNames } from './remote-name-listing'
import { readRemoteUrl } from './remote-url-probe'
import { readCachedRemoteVerbose } from './remote-verbose-cache'
import { getRemoteUrl } from './repo-remote-queries'
import { isTaskRepositoryIneligible } from './task-repository-eligibility'
import { secondaryHeadReaders } from '../../github/client/lookup/branch-review-heads'
import {
  getReviewBranchSource,
  getTrackedUpstreamBranch
} from '../../github/client/lookup/tracked-upstream-branch'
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

  // Perf contract (#102639): signed review-source snapshots stay cached past 30s (up to 5m) and
  // resolve review sources and local untracked push refs without spawning `git for-each-ref`.
  it('reuses signed review sources past 30s and skips git for-each-ref locally', async () => {
    const repoPath = await createRepo()
    const globalConfigPath = join(repoPath, '..', 'global.gitconfig')
    await writeFile(globalConfigPath, '[push]\n\tdefault = current\n')
    vi.stubEnv('GIT_CONFIG_GLOBAL', globalConfigPath)
    git(repoPath, ['config', 'user.name', 'Perf Test'])
    git(repoPath, ['config', 'user.email', 'perf@example.invalid'])
    git(repoPath, ['config', 'commit.gpgsign', 'false'])
    git(repoPath, ['config', 'tag.gpgsign', 'false'])
    git(repoPath, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
    git(repoPath, ['commit', '--quiet', '--allow-empty', '-m', 'base'])
    git(repoPath, ['remote', 'add', 'origin', 'https://github.com/acme/app.git'])
    git(repoPath, ['remote', 'add', 'fork', 'https://github.com/fork/app.git'])
    for (let index = 0; index < 10; index += 1) {
      git(repoPath, ['remote', 'add', `pr-fork-${index}`, `https://github.com/u${index}/app.git`])
    }
    git(repoPath, ['checkout', '--quiet', '-b', 'feature'])
    const tip = git(repoPath, ['rev-parse', 'HEAD'])
    git(repoPath, ['update-ref', 'refs/remotes/fork/feature', tip])
    git(repoPath, ['tag', '-a', 'v1', '-m', 'peeled tag'])

    let forEachRefSpawns = 0
    let configSpawns = 0
    let remoteVerboseSpawns = 0
    const original = gitRunner.gitExecFileAsync
    vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation(async (args, options) => {
      if (args[0] === 'for-each-ref') {
        forEachRefSpawns += 1
      } else if (args[0] === 'config') {
        configSpawns += 1
      } else if (args[0] === 'remote' && args[1] === '-v') {
        remoteVerboseSpawns += 1
      }
      return original(args, options)
    })

    // Advance past the 2s racy-write hashing window so stat signatures stay stable across fake ticks.
    vi.advanceTimersByTime(10_000)

    const initial = await getReviewBranchSource(repoPath, 'feature')
    expect(initial.remoteName).toBe('origin')
    expect(initial.pushBranchName).toBeUndefined()
    expect(forEachRefSpawns).toBe(0)
    expect(configSpawns).toBe(1)
    expect(remoteVerboseSpawns).toBe(1)

    vi.advanceTimersByTime(60_000)
    const cached = await getReviewBranchSource(repoPath, 'feature')
    expect(cached.remoteName).toBe('origin')
    expect(forEachRefSpawns).toBe(0)
    expect(configSpawns).toBe(1)
    expect(remoteVerboseSpawns).toBe(1)

    const originRepo = { owner: 'acme', repo: 'app', host: 'github.com' }
    const readUntrackedHead = () =>
      secondaryHeadReaders([repoPath, 'feature', null, {}], originRepo, false)[2]()

    await expect(readUntrackedHead()).resolves.toEqual({
      branch: { remoteName: 'fork', branchName: 'feature' },
      headRepo: { owner: 'fork', repo: 'app', host: 'github.com' }
    })
    expect(forEachRefSpawns).toBe(0)

    git(repoPath, ['pack-refs', '--all'])
    await expect(readUntrackedHead()).resolves.toEqual({
      branch: { remoteName: 'fork', branchName: 'feature' },
      headRepo: { owner: 'fork', repo: 'app', host: 'github.com' }
    })
    expect(forEachRefSpawns).toBe(0)

    git(repoPath, ['update-ref', 'refs/remotes/origin/feature', tip])
    await expect(readUntrackedHead()).resolves.toBeNull()
    expect(forEachRefSpawns).toBe(0)

    await writeFile(globalConfigPath, '[push]\n\tdefault = nothing\n# invalidated\n')
    const afterGlobalEdit = await getReviewBranchSource(repoPath, 'feature')
    expect(afterGlobalEdit.pushBranchName).toBeNull()
    expect(forEachRefSpawns).toBe(0)
    expect(configSpawns).toBe(2)
    expect(remoteVerboseSpawns).toBe(2)
  })

  it('keeps racy-window config signing active for >64 KiB git configs', async () => {
    const repoPath = await createRepo()
    git(repoPath, ['remote', 'add', 'origin', 'https://github.com/acme/app.git'])
    git(repoPath, ['remote', 'add', 'fork', 'https://github.com/fork/app.git'])
    git(repoPath, ['config', 'branch.feature.pushRemote', 'fork'])
    const padding = Array.from(
      { length: 1200 },
      (_, i) => `[branch "pad-${i}"]\n\tremote = origin\n\tmerge = refs/heads/pad-${i}\n`
    ).join('')
    await appendFile(join(repoPath, '.git', 'config'), `\n${padding}`)

    const beforeEdit = await getReviewBranchSource(repoPath, 'feature')
    expect(beforeEdit.remoteName).toBe('fork')

    // Edit within the 2s racy window; signing hashes >64 KiB configs instead of falling back to unsigned TTL.
    git(repoPath, ['config', 'branch.feature.pushRemote', 'origin'])
    const afterEdit = await getReviewBranchSource(repoPath, 'feature')
    expect(afterEdit.remoteName).toBe('origin')
  })
})
