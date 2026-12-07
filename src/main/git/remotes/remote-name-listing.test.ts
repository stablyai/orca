import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const gitReads = vi.hoisted(() => {
  const pending: ((stdout: string) => void)[] = []
  return { pending }
})

vi.mock('../command-runner/git-exec-file', () => ({
  gitExecFileAsync: () =>
    new Promise<{ stdout: string; stderr: string }>((resolve) => {
      gitReads.pending.push((stdout) => resolve({ stdout, stderr: '' }))
    })
}))

// Unsigned (as on WSL, or when the config cannot be stamped): listings live on the 30 s TTL alone.
vi.mock('./effective-git-config-signature', () => ({
  readEffectiveLocalGitConfigSignature: async () => undefined
}))

import { _resetRemoteNameListingCache, listCachedRemoteNames } from './remote-name-listing'

async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn++) {
    await Promise.resolve()
  }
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
  it('keeps the newer listing when an older read at another admission tier finishes last', async () => {
    const older = listCachedRemoteNames('/repo', null, { admissionTier: 'background' })
    await settle()
    vi.setSystemTime(1_000_500)
    // The remote list changed in between; this read sees it.
    const newer = listCachedRemoteNames('/repo', null, { admissionTier: 'interactive' })
    await settle()
    expect(gitReads.pending).toHaveLength(2)

    gitReads.pending[1]!('origin\nfork\n')
    await expect(newer).resolves.toEqual(['origin', 'fork'])
    gitReads.pending[0]!('origin\n')
    await expect(older).resolves.toEqual(['origin'])

    await expect(listCachedRemoteNames('/repo', null)).resolves.toEqual(['origin', 'fork'])
    expect(gitReads.pending).toHaveLength(2)
  })

  it('caches a newer read that finishes after an older one', async () => {
    const older = listCachedRemoteNames('/repo', null, { admissionTier: 'background' })
    await settle()
    vi.setSystemTime(1_000_500)
    const newer = listCachedRemoteNames('/repo', null, { admissionTier: 'interactive' })
    await settle()

    gitReads.pending[0]!('origin\n')
    await older
    gitReads.pending[1]!('origin\nfork\n')
    await newer

    await expect(listCachedRemoteNames('/repo', null)).resolves.toEqual(['origin', 'fork'])
    expect(gitReads.pending).toHaveLength(2)
  })
})
