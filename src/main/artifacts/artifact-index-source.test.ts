import { describe, expect, it } from 'vitest'
import { parseExternalArtifactIndex, readExternalArtifactIndex } from './artifact-index-source'

const NOW = Date.parse('2026-12-07T12:00:00.000Z')

function fakeFetch(routes: Record<string, { status: number; body?: string }>): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const route = routes[url]
    if (!route) {
      throw new Error(`unexpected ${init?.method ?? 'GET'} ${url}`)
    }
    return new Response(init?.method === 'HEAD' ? null : (route.body ?? ''), {
      status: route.status
    })
  }) as typeof fetch
}

describe('parseExternalArtifactIndex', () => {
  it('reads a wrapped or bare array, keeping only absolute http(s) entries once', () => {
    const wrapped = parseExternalArtifactIndex(
      JSON.stringify({
        artifacts: [
          {
            url: 'https://s3.example/a.html',
            title: '  A  ',
            publishedAt: '2026-12-01T10:00:00Z',
            expiresAt: '2026-12-20T10:00:00Z',
            sizeBytes: 12,
            contentType: 'text/markdown'
          },
          { url: 'https://s3.example/a.html' },
          { url: 'ftp://s3.example/b.html' },
          { url: 'not a url' },
          { url: 'https://s3.example/c.html', publishedAt: 'never', sizeBytes: -1 }
        ]
      })
    )
    expect(wrapped).toEqual([
      {
        url: 'https://s3.example/a.html',
        title: 'A',
        publishedAt: '2026-12-01T10:00:00.000Z',
        expiresAt: '2026-12-20T10:00:00.000Z',
        sizeBytes: 12,
        contentType: 'text/markdown'
      },
      { url: 'https://s3.example/c.html' }
    ])
    expect(parseExternalArtifactIndex('[{"url":"https://s3.example/d.html"}]')).toHaveLength(1)
  })

  it('returns nothing for malformed JSON or a missing artifacts array', () => {
    expect(parseExternalArtifactIndex('{')).toEqual([])
    expect(parseExternalArtifactIndex('{"artifacts":{}}')).toEqual([])
  })
})

describe('readExternalArtifactIndex', () => {
  it('maps entries and marks a gone object as expired', async () => {
    const fetchImpl = fakeFetch({
      'https://s3.example/index.json': {
        status: 200,
        body: JSON.stringify({
          artifacts: [
            { url: 'https://s3.example/live.html', title: 'Live', sizeBytes: 3 },
            { url: 'https://s3.example/gone.html' },
            { url: 'https://s3.example/expired.html', expiresAt: '2026-12-01T00:00:00Z' }
          ]
        })
      },
      'https://s3.example/live.html': { status: 200 },
      'https://s3.example/gone.html': { status: 404 },
      'https://s3.example/expired.html': { status: 200 }
    })
    const items = await readExternalArtifactIndex('https://s3.example/index.json', {
      now: NOW,
      fetchImpl
    })
    expect(items.map((item) => item.shareUrl)).toEqual([
      'https://s3.example/live.html',
      'https://s3.example/gone.html',
      'https://s3.example/expired.html'
    ])
    const [live, gone, expired] = items
    expect(live.artifact).toMatchObject({
      title: 'Live',
      byteSize: 3,
      expiresAt: '',
      source: 'external',
      sourceContentType: 'text/html',
      originalFileName: 'live.html'
    })
    expect(Date.parse(gone.artifact.expiresAt)).toBeLessThan(NOW)
    expect(Date.parse(expired.artifact.expiresAt)).toBeLessThan(NOW)
    expect(new Set(items.map(({ artifact }) => artifact.slug)).size).toBe(3)
  })

  it('reads nothing when the index is missing, errors or is not configured', async () => {
    expect(await readExternalArtifactIndex(undefined)).toEqual([])
    expect(await readExternalArtifactIndex('file:///tmp/index.json')).toEqual([])
    expect(
      await readExternalArtifactIndex('https://s3.example/index.json', {
        now: NOW,
        fetchImpl: fakeFetch({ 'https://s3.example/index.json': { status: 403 } })
      })
    ).toEqual([])
    expect(
      await readExternalArtifactIndex('https://s3.example/index.json', {
        now: NOW,
        fetchImpl: (async () => {
          throw new Error('offline')
        }) as typeof fetch
      })
    ).toEqual([])
  })
})
