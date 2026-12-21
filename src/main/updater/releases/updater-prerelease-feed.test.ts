import { describe, expect, it, vi } from 'vitest'
import { fetchNewerReleaseTagsWithReadiness } from './updater-prerelease-feed'

const { mainHttpFetchMock } = vi.hoisted(() => ({ mainHttpFetchMock: vi.fn() }))

vi.mock('../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: mainHttpFetchMock, proxySession: () => null })
}))

const RELEASES = 'https://github.com/stablyai/orca/releases'
const NOW = Date.parse('2026-12-18T20:00:00Z')

function serveFeed(entries: { tag: string; updated: string }[]): void {
  const body = `<feed>${entries
    .map(
      ({ tag, updated }) =>
        `<entry><updated>${updated}</updated><link href="${RELEASES}/tag/${tag}"/></entry>`
    )
    .join('')}</feed>`
  mainHttpFetchMock.mockImplementation(() => Promise.resolve(new Response(body, { status: 200 })))
}

describe('fetchNewerReleaseTagsWithReadiness publishing window', () => {
  const resolve = (currentVersion = '1.4.312') =>
    fetchNewerReleaseTagsWithReadiness(currentVersion, 1, {
      includePrerelease: false,
      now: NOW,
      probeManifestStatus: async (tag) => ({
        readiness: tag === 'v1.4.314' ? 'not-ready' : 'ready',
        daemonProtocolVersion: null
      })
    })

  it('waits on a newest tag that is still publishing', async () => {
    serveFeed([
      { tag: 'v1.4.314', updated: '2026-12-18T10:00:00Z' },
      { tag: 'v1.4.313', updated: '2026-12-17T15:24:11Z' }
    ])
    await expect(resolve()).resolves.toMatchObject({ state: 'not-ready', lastGoodTag: 'v1.4.313' })
  })

  it('offers the last-good release when the newest tag never finished publishing', async () => {
    serveFeed([
      { tag: 'v1.4.314', updated: '2026-12-17T16:00:00Z' },
      { tag: 'v1.4.313', updated: '2026-12-16T15:24:11Z' }
    ])
    await expect(resolve()).resolves.toMatchObject({ state: 'ready', tags: ['v1.4.313'] })
  })

  it('stops waiting once a client on the last-good release sees only abandoned newer tags', async () => {
    serveFeed([
      { tag: 'v1.4.314', updated: '2026-12-17T16:00:00Z' },
      { tag: 'v1.4.313', updated: '2026-12-16T15:24:11Z' }
    ])
    await expect(resolve('1.4.313')).resolves.toMatchObject({ state: 'no-newer' })
  })

  it('cancels early after two stable candidates even when preceded by an RC and followed by a stalled stream', async () => {
    const encoder = new TextEncoder()
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `<feed>` +
              `<entry><updated>2026-12-18T19:00:00Z</updated><link href="${RELEASES}/tag/v1.4.313-rc.1"/></entry>` +
              `<entry><updated>2026-12-18T18:00:00Z</updated><link href="${RELEASES}/tag/v1.4.312"/></entry>` +
              `<entry><updated>2026-12-17T18:00:00Z</updated><link href="${RELEASES}/tag/v1.4.311"/></entry>`
          )
        )
      },
      cancel() {
        cancelled = true
      }
    })
    mainHttpFetchMock.mockResolvedValue(new Response(body, { status: 200 }))
    await expect(
      fetchNewerReleaseTagsWithReadiness('1.4.311', 1, {
        includePrerelease: false,
        now: NOW,
        probeManifestStatus: async () => ({ readiness: 'ready', daemonProtocolVersion: null })
      })
    ).resolves.toMatchObject({ state: 'ready', tags: ['v1.4.312'] })
    expect(cancelled).toBe(true)
  })

  it('propagates feed failure diagnostic detail', async () => {
    mainHttpFetchMock.mockResolvedValue(new Response('not found', { status: 404 }))
    await expect(
      fetchNewerReleaseTagsWithReadiness('1.4.311', 1, { includePrerelease: false, now: NOW })
    ).resolves.toMatchObject({
      state: 'unavailable',
      unavailableReason: 'feed',
      detail: 'Release feed returned HTTP 404 (https://github.com/stablyai/orca/releases.atom)'
    })
  })
})
