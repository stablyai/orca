// Perf contract (#52025): repeated `readRemoteUrl`, `getRemoteUrl`, and `resolveOriginWithStandIn` polls
// previously spawned uncached `git remote get-url` and `git remote -v` processes on every call even
// when `.git/config` was unchanged.
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitRunner from '../command-runner/git-exec-file'
import * as gitConfigSignature from '../../github/repositories/local-git-config-signature'
import { resolveOriginWithStandIn } from './origin-stand-in-remote'
import { _resetRemoteNameListingCache } from './remote-name-listing'
import { readRemoteUrl } from './remote-url-probe'
import { getRemoteUrl } from './repo-remote-queries'

const roots: string[] = []

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe']
  }).trim()
}

async function createRepo(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'topo-remote-url-probe-perf-')))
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
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(tmpdir(), `topo-no-global-gitconfig-${process.pid}`))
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
    git(repoPath, ['remote', 'add', 'origin', 'https://github.com/brandonhsz/Topoductor.git'])

    const spawns = spyRemoteSpawns()

    const [a, b, c] = await Promise.all([
      readRemoteUrl({ repoPath }, 'origin'),
      readRemoteUrl({ repoPath: alternatePath(repoPath) }, 'origin'),
      getRemoteUrl(repoPath)
    ])
    expect(a?.trim()).toBe('https://github.com/brandonhsz/Topoductor.git')
    expect(b?.trim()).toBe('https://github.com/brandonhsz/Topoductor.git')
    expect(c).toBe('https://github.com/brandonhsz/Topoductor.git')

    const d = await readRemoteUrl({ repoPath: alternatePath(repoPath) }, 'origin')
    expect(d?.trim()).toBe('https://github.com/brandonhsz/Topoductor.git')
    expect(spawns.getUrlCount()).toBe(1)

    git(repoPath, [
      'remote',
      'set-url',
      'origin',
      'https://github.com/brandonhsz/Topoductor-next.git'
    ])
    const updated = await getRemoteUrl(repoPath)
    expect(updated).toBe('https://github.com/brandonhsz/Topoductor-next.git')
    expect(spawns.getUrlCount()).toBe(2)
  })

  it('caches signed missing remotes and invalidates as soon as the remote is added', async () => {
    const repoPath = await createRepo()
    const spawns = spyRemoteSpawns()

    await expect(readRemoteUrl({ repoPath }, 'missing-remote')).rejects.toThrow(
      /No such remote 'missing-remote'/
    )
    await expect(
      readRemoteUrl({ repoPath: alternatePath(repoPath) }, 'missing-remote')
    ).rejects.toThrow(/No such remote 'missing-remote'/)
    expect(spawns.getUrlCount()).toBe(1)

    git(repoPath, [
      'remote',
      'add',
      'missing-remote',
      'https://github.com/brandonhsz/Topoductor.git'
    ])
    const added = await readRemoteUrl({ repoPath }, 'missing-remote')
    expect(added?.trim()).toBe('https://github.com/brandonhsz/Topoductor.git')
    expect(spawns.getUrlCount()).toBe(2)
  })

  it('caches signed origin stand-in verbose remote probes and invalidates on remote edits', async () => {
    const repoPath = await createRepo()
    git(repoPath, ['remote', 'add', 'github', 'https://github.com/brandonhsz/Topoductor.git'])

    const spawns = spyRemoteSpawns()

    const resolve = (name: string) => Promise.resolve(name === 'origin' ? null : `resolved:${name}`)
    expect(await resolveOriginWithStandIn(repoPath, null, {}, resolve)).toBe('resolved:github')
    expect(await resolveOriginWithStandIn(alternatePath(repoPath), null, {}, resolve)).toBe(
      'resolved:github'
    )
    expect({ names: spawns.remoteNameCount(), verbose: spawns.remoteVerboseCount() }).toEqual({
      names: 1,
      verbose: 1
    })

    git(repoPath, ['remote', 'rename', 'github', 'primary'])
    expect(await resolveOriginWithStandIn(repoPath, null, {}, resolve)).toBe('resolved:primary')
    expect({ names: spawns.remoteNameCount(), verbose: spawns.remoteVerboseCount() }).toEqual({
      names: 2,
      verbose: 2
    })
  })

  it('does not join an in-flight remote URL probe started under an older config signature', async () => {
    const repoPath = await createRepo()
    git(repoPath, ['remote', 'add', 'origin', 'https://github.com/brandonhsz/Topoductor-old.git'])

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
      git(repoPath, [
        'remote',
        'set-url',
        'origin',
        'https://github.com/brandonhsz/Topoductor-new.git'
      ])
      secondRead = readRemoteUrl({ repoPath }, 'origin')
    } finally {
      releaseFirst.resolve()
    }

    const [firstUrl, secondUrl] = await Promise.all([firstRead, secondRead])
    expect(firstUrl?.trim()).toBe('https://github.com/brandonhsz/Topoductor-old.git')
    expect(secondUrl?.trim()).toBe('https://github.com/brandonhsz/Topoductor-new.git')
    expect(calls).toBe(2)
  })

  // Perf contract for #52404: unsigned (WSL/UNC) probes share one in-flight Git read.
  it('coalesces concurrent unsigned remote URL and stand-in probes without caching them', async () => {
    const repoPath = await createRepo()
    git(repoPath, ['remote', 'add', 'github', 'https://github.com/brandonhsz/Topoductor.git'])
    vi.spyOn(gitConfigSignature, 'readLocalGitConfigSignature').mockResolvedValue(undefined)

    const spawns = spyRemoteSpawns()
    const [u1, u2] = await Promise.all([
      readRemoteUrl({ repoPath }, 'github'),
      readRemoteUrl({ repoPath: alternatePath(repoPath) }, 'github')
    ])
    expect(u1?.trim()).toBe('https://github.com/brandonhsz/Topoductor.git')
    expect(u2).toBe(u1)
    expect(spawns.getUrlCount()).toBe(1)

    // Without a config signature nothing proves the answer is still current, so the next read re-probes.
    git(repoPath, [
      'remote',
      'set-url',
      'github',
      'https://github.com/brandonhsz/Topoductor-fork.git'
    ])
    expect((await readRemoteUrl({ repoPath }, 'github'))?.trim()).toBe(
      'https://github.com/brandonhsz/Topoductor-fork.git'
    )
    expect(spawns.getUrlCount()).toBe(2)

    const resolve = (name: string) => Promise.resolve(name === 'origin' ? null : `resolved:${name}`)
    const [s1, s2] = await Promise.all([
      resolveOriginWithStandIn(repoPath, null, {}, resolve),
      resolveOriginWithStandIn(alternatePath(repoPath), null, {}, resolve)
    ])
    expect(s1).toBe('resolved:github')
    expect(s2).toBe('resolved:github')
    expect(spawns.remoteVerboseCount()).toBe(1)
  })
})
