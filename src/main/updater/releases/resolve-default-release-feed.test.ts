import { afterEach, describe, expect, it, vi } from 'vitest'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import type * as ReleaseReadiness from './updater-release-readiness'

const { requestReleaseHeadMock, getPlatformManifestStatusMock, fetchReleaseFeedTagsMock } =
  vi.hoisted(() => ({
    requestReleaseHeadMock: vi.fn(),
    getPlatformManifestStatusMock:
      vi.fn<(tag: string) => Promise<ReleaseReadiness.PlatformManifestStatus>>(),
    fetchReleaseFeedTagsMock: vi.fn()
  }))

vi.mock('./updater-release-readiness', async (importOriginal) => {
  const actual = await importOriginal<typeof ReleaseReadiness>()
  return {
    ...actual,
    requestReleaseHead: requestReleaseHeadMock,
    getPlatformManifestStatus: getPlatformManifestStatusMock
  }
})
vi.mock('./updater-release-feed-fetch', () => ({
  fetchReleaseFeedTags: fetchReleaseFeedTagsMock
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
    requestReleaseHeadMock.mockResolvedValue({
      statusCode: 302,
      redirectUrl: 'https://github.com/stablyai/orca/releases/tag/v1.5.0'
    })
    getPlatformManifestStatusMock.mockResolvedValue({
      readiness: 'ready',
      daemonProtocolVersion: PROTOCOL_VERSION
    })

    const result = await resolveDefaultReleaseFeed(baseParams)

    expect(result).toEqual({ kind: 'not-available', delayedUpdate: null })
    expect(requestReleaseHeadMock).toHaveBeenCalledTimes(1)
    expect(fetchReleaseFeedTagsMock).not.toHaveBeenCalled()
  })

  it('returns ready without fetching releases.atom when latest tag is newer and manifest-ready', async () => {
    requestReleaseHeadMock.mockResolvedValue({
      statusCode: 302,
      redirectUrl: 'https://github.com/stablyai/orca/releases/tag/v1.6.0'
    })
    getPlatformManifestStatusMock.mockResolvedValue({
      readiness: 'ready',
      daemonProtocolVersion: PROTOCOL_VERSION
    })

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
    expect(fetchReleaseFeedTagsMock).not.toHaveBeenCalled()
  })

  it('reuses a single-resolution manifest probe on not-ready fallthrough and probes fresh on the next check', async () => {
    requestReleaseHeadMock.mockResolvedValue({
      statusCode: 302,
      redirectUrl: 'https://github.com/stablyai/orca/releases/tag/v1.6.0'
    })
    fetchReleaseFeedTagsMock.mockResolvedValue([
      { tag: 'v1.6.0', version: '1.6.0', releasedAt: null },
      { tag: 'v1.5.1', version: '1.5.1', releasedAt: null }
    ])
    getPlatformManifestStatusMock.mockImplementation(async (tag) =>
      tag === 'v1.6.0'
        ? { readiness: 'not-ready', daemonProtocolVersion: null }
        : { readiness: 'ready', daemonProtocolVersion: PROTOCOL_VERSION }
    )

    const lastGood = await resolveDefaultReleaseFeed(baseParams)
    expect(lastGood).toMatchObject({
      kind: 'ready',
      tags: ['v1.5.1'],
      lastGoodTag: 'v1.5.1',
      source: 'last-good'
    })
    // v1.6.0 was probed once in the fast path and reused during releases.atom selection.
    expect(
      getPlatformManifestStatusMock.mock.calls.filter(([tag]) => tag === 'v1.6.0')
    ).toHaveLength(1)
    expect(
      getPlatformManifestStatusMock.mock.calls.filter(([tag]) => tag === 'v1.5.1')
    ).toHaveLength(1)

    // Next resolution creates a fresh cache and picks up v1.6.0 once ready.
    getPlatformManifestStatusMock.mockResolvedValue({
      readiness: 'ready',
      daemonProtocolVersion: PROTOCOL_VERSION
    })
    const recovered = await resolveDefaultReleaseFeed(baseParams)
    expect(recovered).toMatchObject({
      kind: 'ready',
      tags: ['v1.6.0'],
      source: 'newer'
    })
    expect(
      getPlatformManifestStatusMock.mock.calls.filter(([tag]) => tag === 'v1.6.0')
    ).toHaveLength(2)
  })

  it('falls through to releases.atom when latest stable tag is held for daemon protocol so a compatible intermediate release is offered', async () => {
    requestReleaseHeadMock.mockResolvedValue({
      statusCode: 302,
      redirectUrl: 'https://github.com/stablyai/orca/releases/tag/v1.7.0'
    })
    fetchReleaseFeedTagsMock.mockResolvedValue([
      { tag: 'v1.7.0', version: '1.7.0', releasedAt: null },
      { tag: 'v1.6.0', version: '1.6.0', releasedAt: null }
    ])
    getPlatformManifestStatusMock.mockImplementation(async (tag) =>
      tag === 'v1.7.0'
        ? { readiness: 'ready', daemonProtocolVersion: PROTOCOL_VERSION - 1 }
        : { readiness: 'ready', daemonProtocolVersion: PROTOCOL_VERSION }
    )

    const result = await resolveDefaultReleaseFeed(baseParams)

    expect(result).toMatchObject({
      kind: 'ready',
      url: 'https://github.com/stablyai/orca/releases/download/v1.6.0',
      tags: ['v1.6.0'],
      source: 'newer'
    })
    expect(
      getPlatformManifestStatusMock.mock.calls.filter(([tag]) => tag === 'v1.7.0')
    ).toHaveLength(1)
  })
})
