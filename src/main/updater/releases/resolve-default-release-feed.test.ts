import { afterEach, describe, expect, it, vi } from 'vitest'

const { fetchLatestStableReleaseTagMock, fetchNewerReleaseTagsWithReadinessMock } = vi.hoisted(
  () => ({
    fetchLatestStableReleaseTagMock: vi.fn(),
    fetchNewerReleaseTagsWithReadinessMock: vi.fn()
  })
)

vi.mock('./updater-latest-stable-release', () => ({
  fetchLatestStableReleaseTag: fetchLatestStableReleaseTagMock
}))
vi.mock('./updater-prerelease-feed', () => ({
  fetchNewerReleaseTagsWithReadiness: fetchNewerReleaseTagsWithReadinessMock
}))

import { resolveDefaultReleaseFeed } from './resolve-default-release-feed'

afterEach(() => {
  vi.clearAllMocks()
})

const baseParams = {
  currentVersion: '1.5.0',
  team: undefined,
  includePrerelease: false,
  memberChannel: null,
  ignoreDelay: false,
  getUpdateDelayDays: () => 0
}

describe('resolveDefaultReleaseFeed HEAD /releases/latest fast-path', () => {
  it('returns not-available without fetching releases.atom when latest tag is current or older', async () => {
    fetchLatestStableReleaseTagMock.mockResolvedValue({ tag: 'v1.5.0' })

    const result = await resolveDefaultReleaseFeed(baseParams)

    expect(result).toEqual({ kind: 'not-available', delayedUpdate: null })
    expect(fetchLatestStableReleaseTagMock).toHaveBeenCalledTimes(1)
    expect(fetchNewerReleaseTagsWithReadinessMock).not.toHaveBeenCalled()
  })

  it('returns ready without fetching releases.atom when latest tag is newer and manifest-ready', async () => {
    fetchLatestStableReleaseTagMock.mockResolvedValue({ tag: 'v1.6.0' })

    const result = await resolveDefaultReleaseFeed(baseParams)

    expect(result).toEqual({
      kind: 'ready',
      url: 'https://github.com/stablyai/orca/releases/download/v1.6.0',
      tags: ['v1.6.0'],
      includePrerelease: false,
      delayedUpdate: null,
      prereleaseFallback: null,
      lastGoodTag: null,
      source: 'newer'
    })
    expect(fetchNewerReleaseTagsWithReadinessMock).not.toHaveBeenCalled()
  })

  it('falls through to releases.atom when latest tag is not ready or probe misses', async () => {
    fetchLatestStableReleaseTagMock.mockResolvedValueOnce({ tag: null, notReadyTag: 'v1.6.0' })
    fetchNewerReleaseTagsWithReadinessMock.mockResolvedValueOnce({
      tags: [],
      state: 'not-ready',
      lastGoodTag: 'v1.5.1'
    })

    const lastGood = await resolveDefaultReleaseFeed(baseParams)
    expect(lastGood).toMatchObject({
      kind: 'ready',
      tags: ['v1.5.1'],
      lastGoodTag: 'v1.5.1',
      source: 'last-good'
    })

    fetchLatestStableReleaseTagMock.mockResolvedValueOnce({ tag: null })
    fetchNewerReleaseTagsWithReadinessMock.mockResolvedValueOnce({
      tags: ['v1.6.0'],
      state: 'ready'
    })

    const recovered = await resolveDefaultReleaseFeed(baseParams)
    expect(recovered).toMatchObject({
      kind: 'ready',
      tags: ['v1.6.0'],
      source: 'newer'
    })
    expect(fetchNewerReleaseTagsWithReadinessMock).toHaveBeenCalledTimes(2)
  })
})
