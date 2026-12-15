import { describe, expect, it } from 'vitest'
import { scanGiteaPullRequests } from './pull-request-scan-cache'
import type { RawGiteaPullRequest } from './pull-request-mappers'

function prOf(index: number): RawGiteaPullRequest {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scanner only reads iid off each row.
  return { iid: index, title: `pr ${index}` } as unknown as RawGiteaPullRequest
}

describe('scanGiteaPullRequests under a server-capped page size', () => {
  // Self-hosted Gitea MAX_RESPONSE_ITEMS=20 with our limit=50: every page is short (20 < 50),
  // but the Link header still says rel="next" until the true last page.
  it('keeps scanning past short pages while Link says next, then completes', async () => {
    const fetchedPages: number[] = []
    const result = await scanGiteaPullRequests(
      'repo::capped::strict',
      async (page) => {
        fetchedPages.push(page)
        if (page <= 2) {
          return {
            list: Array.from({ length: 20 }, (_, i) => prOf((page - 1) * 20 + i + 1)),
            hasMore: true
          }
        }
        return { list: [prOf(41)], hasMore: false }
      },
      50,
      5
    )
    expect(result.status).toBe('complete')
    expect(result.pullRequests).toHaveLength(41)
    expect(fetchedPages).toEqual([1, 2, 3])
  })

  it('caps at maxPages when Link always says next', async () => {
    const result = await scanGiteaPullRequests(
      'repo::endless::strict',
      async () => ({ list: Array.from({ length: 20 }, (_, i) => prOf(i + 1)), hasMore: true }),
      50,
      3
    )
    expect(result.status).toBe('capped')
    expect(result.pullRequests).toHaveLength(60)
  })

  it('fails when a page fetch returns null', async () => {
    const result = await scanGiteaPullRequests(
      'repo::dead::strict',
      async (page) => (page === 1 ? { list: [prOf(1)], hasMore: true } : null),
      50,
      5
    )
    expect(result.status).toBe('failed')
    expect(result.pullRequests).toHaveLength(1)
  })
})
