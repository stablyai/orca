import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatedReleaseTag } from './updater-release-delay'
import type { PlatformManifestStatus } from './updater-release-readiness'
import { fetchNewerReleaseTagsWithReadiness } from './updater-prerelease-feed'

const { feedTags } = vi.hoisted(() => {
  const current: DatedReleaseTag[] = []
  return { feedTags: { current } }
})

vi.mock('./updater-release-feed-fetch', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchReleaseFeedTags: async () => feedTags.current
}))
vi.mock('./updater-release-delay', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // The Atom list always settles these cases; history paging is never needed.
  fetchOlderReleaseTags: async () => null
}))

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 2)

function release(version: string, ageDays = 10): DatedReleaseTag {
  return { tag: `v${version}`, version, releasedAt: NOW - ageDays * DAY_MS }
}

const ready = async (_tag: string): Promise<PlatformManifestStatus> => ({
  readiness: 'ready',
  daemonProtocolVersion: null
})

describe('fetchNewerReleaseTagsWithReadiness minExclusiveVersion', () => {
  beforeEach(() => {
    feedTags.current = [
      release('1.4.288'),
      release('1.4.287'),
      release('1.4.286'),
      release('1.4.285')
    ]
  })

  it('probes readiness only for releases above the floor', async () => {
    const probeManifestStatus = vi.fn(ready)
    const result = await fetchNewerReleaseTagsWithReadiness('1.4.285', 1, {
      includePrerelease: false,
      minExclusiveVersion: '1.4.287',
      probeManifestStatus
    })
    expect(result).toEqual({ state: 'ready', tags: ['v1.4.288'] })
    expect(probeManifestStatus.mock.calls.map(([tag]) => tag)).toEqual(['v1.4.288'])
  })

  it('makes no readiness requests when nothing exceeds the floor', async () => {
    const probeManifestStatus = vi.fn(ready)
    const result = await fetchNewerReleaseTagsWithReadiness('1.4.285', 1, {
      includePrerelease: false,
      minExclusiveVersion: '1.4.288',
      probeManifestStatus
    })
    expect(result.state).toBe('no-newer')
    expect(probeManifestStatus).not.toHaveBeenCalled()
  })

  it('never returns a last-good tag at or below the floor', async () => {
    const probeManifestStatus = vi.fn(async (tag: string): Promise<PlatformManifestStatus> => ({
      readiness: tag === 'v1.4.288' ? 'not-ready' : 'ready',
      daemonProtocolVersion: null
    }))
    const result = await fetchNewerReleaseTagsWithReadiness('1.4.285', 1, {
      includePrerelease: false,
      minExclusiveVersion: '1.4.287',
      probeManifestStatus
    })
    expect(result).toEqual({ state: 'not-ready', tags: [] })
  })

  it('still applies the update delay relative to the running version', async () => {
    feedTags.current = [release('1.4.288', 1), release('1.4.287', 5), release('1.4.286', 10)]
    const result = await fetchNewerReleaseTagsWithReadiness('1.4.285', 1, {
      includePrerelease: false,
      minExclusiveVersion: '1.4.286',
      minReleaseAgeMs: 3 * DAY_MS,
      now: NOW,
      probeManifestStatus: ready
    })
    // 288 is inside the delay, so 287 is the newest offerable release above the floor.
    expect(result.tags).toEqual(['v1.4.287'])
    expect(result.releaseDelay?.heldRelease?.version).toBe('1.4.288')
  })
})
