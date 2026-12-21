import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mainHttpFetchMock } = vi.hoisted(() => ({ mainHttpFetchMock: vi.fn() }))
vi.mock('../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: mainHttpFetchMock, proxySession: () => null })
}))

import { fetchReleaseFeedTags } from './updater-release-feed-fetch'

const ENTRY =
  '<entry><updated>2026-12-01T10:00:00Z</updated><link href="https://github.com/stablyai/orca/releases/tag/v1.4.300"/></entry>'
const encoder = new TextEncoder()

const FEED = ['<feed>', ENTRY, '</feed>']
const PARSED = [
  { tag: 'v1.4.300', version: '1.4.300', releasedAt: Date.parse('2026-12-01T10:00:00Z') }
]

// Headers after firstByteMs, then one chunk every chunkGapMs; aborting errors the body like
// net.fetch. With stall, the body never closes after the last chunk.
function feedResponse(chunks: string[], firstByteMs: number, chunkGapMs: number, stall = false) {
  return (_url: string, { signal }: { signal: AbortSignal }) =>
    new Promise<Response>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      setTimeout(() => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            signal.addEventListener('abort', () => controller.error(signal.reason), {
              once: true
            })
            chunks.forEach((chunk, index) => {
              setTimeout(() => {
                if (signal.aborted) {
                  return
                }
                controller.enqueue(encoder.encode(chunk))
                if (index === chunks.length - 1 && !stall) {
                  controller.close()
                }
              }, chunkGapMs * index)
            })
          }
        })
        resolve(new Response(body))
      }, firstByteMs)
    })
}

describe('fetchReleaseFeedTags', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), ms)
      return controller.signal
    })
    mainHttpFetchMock.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('reads a slow 16s trickling feed in a single attempt', async () => {
    const chunks = ['<feed>', ENTRY, ...Array.from({ length: 16 }, () => ' '), '</feed>']
    mainHttpFetchMock.mockImplementation(feedResponse(chunks, 100, 1_000))
    const result = fetchReleaseFeedTags()
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(result).resolves.toEqual(PARSED)
    expect(mainHttpFetchMock).toHaveBeenCalledTimes(1)
  })

  it('waits past the stall timeout for a slow first byte', async () => {
    mainHttpFetchMock.mockImplementation(feedResponse(FEED, 9_000, 100))
    const result = fetchReleaseFeedTags()
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(result).resolves.toEqual(PARSED)
    expect(mainHttpFetchMock).toHaveBeenCalledTimes(1)
  })

  it('retries a mid-body stall and a network error', async () => {
    mainHttpFetchMock
      .mockImplementationOnce(feedResponse(['<feed>'], 100, 100, true))
      .mockRejectedValueOnce(new TypeError('net::ERR_CONNECTION_RESET'))
      .mockImplementationOnce(feedResponse(FEED, 100, 100))
    const result = fetchReleaseFeedTags()
    await vi.advanceTimersByTimeAsync(8_000)
    await expect(result).resolves.toEqual(PARSED)
    expect(mainHttpFetchMock).toHaveBeenCalledTimes(3)
  })

  it('gives up after all 3 attempts stall and reports diagnostic detail', async () => {
    mainHttpFetchMock.mockImplementation(feedResponse(['<feed>'], 3_000, 100, true))
    const onFailure = vi.fn()
    const result = fetchReleaseFeedTags(undefined, { onFailure })
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(result).resolves.toBeNull()
    expect(mainHttpFetchMock).toHaveBeenCalledTimes(3)
    expect(onFailure).toHaveBeenCalledWith(
      'Release feed stalled while downloading (5s idle, https://github.com/stablyai/orca/releases.atom)'
    )
  })

  it('cancels the stream early once shouldStop is satisfied', async () => {
    let cancelled = false
    let emitted = 0
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (emitted === 0) {
            controller.enqueue(encoder.encode(`<feed>${ENTRY}`))
            emitted += 1
            return
          }
          if (emitted === 1) {
            controller.enqueue(
              encoder.encode(
                '<entry><updated>2026-11-30T10:00:00Z</updated><link href="https://github.com/stablyai/orca/releases/tag/v1.4.299"/></entry>'
              )
            )
            emitted += 1
            return
          }
          controller.enqueue(encoder.encode(' trailing '))
          emitted += 1
        },
        cancel() {
          cancelled = true
        }
      },
      { highWaterMark: 0 }
    )
    mainHttpFetchMock.mockResolvedValue(new Response(body))
    const result = await fetchReleaseFeedTags(undefined, {
      shouldStop: (tags) => tags.length >= 1
    })
    expect(result).toEqual(PARSED)
    expect(cancelled).toBe(true)
    expect(emitted).toBe(1)
  })

  it('parses entries identically across arbitrary byte/tag/UTF-8 chunk splits', async () => {
    const raw =
      '<feed>' +
      '<entry><updated>2026-12-02T08:00:00Z</updated><link href="https://github.com/stablyai/orca/releases/tag/v1.4.301"/><content type="html">📁 notes with href="https://github.com/stablyai/orca/releases/tag/v9.9.9"</content></entry>' +
      '<entry><link href="https://github.com/stablyai/orca/releases/tag/v1.4.300"/><updated>2026-12-01T10:00:00Z</updated></entry>' +
      '<entry><link href="https://github.com/stablyai/orca/releases/tag/v1.4.299"/></entry>' +
      '</feed>'
    const bytes = encoder.encode(raw)
    const chunks: Uint8Array[] = []
    for (let i = 0; i < bytes.length; i += 3) {
      chunks.push(bytes.slice(i, i + 3))
    }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk)
        }
        controller.close()
      }
    })
    mainHttpFetchMock.mockResolvedValue(new Response(body))
    await expect(fetchReleaseFeedTags()).resolves.toEqual([
      { tag: 'v1.4.301', version: '1.4.301', releasedAt: Date.parse('2026-12-02T08:00:00Z') },
      { tag: 'v1.4.300', version: '1.4.300', releasedAt: Date.parse('2026-12-01T10:00:00Z') },
      { tag: 'v1.4.299', version: '1.4.299', releasedAt: null }
    ])
  })

  it('reports header timeout, HTTP 5xx, and network error diagnostics', async () => {
    const onHeaderTimeout = vi.fn()
    mainHttpFetchMock.mockImplementation(
      (_url: string, { signal }: { signal: AbortSignal }) =>
        new Promise<Response>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
    )
    const headerPromise = fetchReleaseFeedTags(undefined, { onFailure: onHeaderTimeout })
    await vi.advanceTimersByTimeAsync(50_000)
    await expect(headerPromise).resolves.toBeNull()
    expect(onHeaderTimeout).toHaveBeenCalledWith(
      'Release feed timed out waiting for headers (15s, https://github.com/stablyai/orca/releases.atom)'
    )

    mainHttpFetchMock.mockReset()
    const on503 = vi.fn()
    mainHttpFetchMock.mockImplementation(() =>
      Promise.resolve(new Response('busy', { status: 503 }))
    )
    const serverPromise = fetchReleaseFeedTags(undefined, { onFailure: on503 })
    await vi.advanceTimersByTimeAsync(3_000)
    await expect(serverPromise).resolves.toBeNull()
    expect(on503).toHaveBeenCalledWith(
      'Release feed returned HTTP 503 (https://github.com/stablyai/orca/releases.atom)'
    )

    mainHttpFetchMock.mockReset()
    const onNet = vi.fn()
    mainHttpFetchMock.mockRejectedValue(new TypeError('net::ERR_CONNECTION_CLOSED'))
    const netPromise = fetchReleaseFeedTags(undefined, { onFailure: onNet })
    await vi.advanceTimersByTimeAsync(3_000)
    await expect(netPromise).resolves.toBeNull()
    expect(onNet).toHaveBeenCalledWith(
      'net::ERR_CONNECTION_CLOSED fetching https://github.com/stablyai/orca/releases.atom'
    )
  })

  it('retries a server error', async () => {
    mainHttpFetchMock
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockImplementationOnce(feedResponse(FEED, 100, 100))
    const result = fetchReleaseFeedTags()
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(result).resolves.toEqual(PARSED)
    expect(mainHttpFetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not retry a client error, releases its body, and reports HTTP status', async () => {
    const res = new Response('missing', { status: 404 })
    const onFailure = vi.fn()
    mainHttpFetchMock.mockResolvedValue(res)
    await expect(fetchReleaseFeedTags(undefined, { onFailure })).resolves.toBeNull()
    expect(mainHttpFetchMock).toHaveBeenCalledTimes(1)
    expect(res.bodyUsed).toBe(true)
    expect(onFailure).toHaveBeenCalledWith(
      'Release feed returned HTTP 404 (https://github.com/stablyai/orca/releases.atom)'
    )
  })
})
