import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** A Git read: `start` runs it once admitted, `finish` returns its output. */
type GitRead = { start: () => void; finish: (stdout: string) => void }

const gitReads = vi.hoisted(() => {
  const pending: GitRead[] = []
  return { pending }
})

vi.mock('../command-runner/git-exec-file', () => ({
  gitExecFileAsync: (_args: string[], options: { observeGitRuntime?: (runsIn: string) => void }) =>
    new Promise<{ stdout: string; stderr: string }>((resolve) => {
      gitReads.pending.push({
        start: () => options.observeGitRuntime?.('host'),
        finish: (stdout) => resolve({ stdout, stderr: '' })
      })
    })
}))

// Unsigned (as on WSL, or when the config cannot be stamped): listings live on the 30 s TTL alone.
vi.mock('./effective-git-config-signature', () => ({
  readEffectiveLocalGitConfigSignature: async () => undefined
}))

vi.mock('../../github/repositories/local-git-config-signature', () => ({
  isNonGitHostDirectory: async () => false
}))

import { _resetRemoteNameListingCache, listCachedRemoteNames } from './remote-name-listing'

async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn++) {
    await Promise.resolve()
  }
}

/** The listing a fresh caller gets; a cache miss reads Git, which answers `uncached`. */
async function cachedListing(): Promise<string[] | null> {
  const listing = listCachedRemoteNames('/repo', null)
  await settle()
  const read = gitReads.pending.at(-1)
  read?.start()
  read?.finish('uncached\n')
  return listing
}

/** A background read and a later interactive read of the same repo, both waiting for admission. */
async function overlappingReads() {
  const older = listCachedRemoteNames('/repo', null, { admissionTier: 'background' })
  await settle()
  const newer = listCachedRemoteNames('/repo', null, { admissionTier: 'interactive' })
  await settle()
  const [olderGit, newerGit] = gitReads.pending
  return { older, newer, olderGit: olderGit!, newerGit: newerGit! }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  gitReads.pending.length = 0
  _resetRemoteNameListingCache()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('listCachedRemoteNames', () => {
  it('keeps the newer listing when a read that ran Git earlier finishes last', async () => {
    const { older, newer, olderGit, newerGit } = await overlappingReads()
    olderGit.start()
    newerGit.start()

    newerGit.finish('origin\nfork\n')
    await expect(newer).resolves.toEqual(['origin', 'fork'])
    olderGit.finish('origin\n')
    await expect(older).resolves.toEqual(['origin'])

    await expect(cachedListing()).resolves.toEqual(['origin', 'fork'])
  })
})
