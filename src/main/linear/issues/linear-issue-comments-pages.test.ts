import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LINEAR_COMMENTS_CAP } from '../../../shared/linear/agent-access'
import { getIssueComments } from './linear-issue-comments'

const { rawRequest } = vi.hoisted(() => ({ rawRequest: vi.fn() }))

vi.mock('../accounts/linear-account-client', () => ({
  getClients: async () => [{ workspace: { id: 'workspace-1' } }],
  getPublicFileUrlClient: () => ({ client: { rawRequest } }),
  isAuthError: () => false
}))
vi.mock('../accounts/linear-token-store', () => ({ clearToken: vi.fn() }))

function createdAt(index: number): string {
  return new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString()
}

/** A fake Linear serving `total` comments newest first, `first` per page. */
function serveComments(total: number, options: { failAfter?: string } = {}): void {
  rawRequest.mockImplementation(
    async (_query: string, vars: { id: string; first?: number; after?: string }) => {
      if (options.failAfter && vars.after === options.failAfter) {
        throw new Error('Linear is down')
      }
      const newestFirst = Array.from({ length: total }, (_, i) => total - 1 - i)
      const start = vars.after ? Number(vars.after.replace('cursor-', '')) : 0
      const end = Math.min(total, start + (vars.first ?? 50))
      return {
        data: {
          issue: {
            comments: {
              nodes: newestFirst.slice(start, end).map((index) => ({
                id: `comment-${index}`,
                body: `comment ${index}`,
                createdAt: createdAt(index),
                user: { displayName: 'Ada', avatarUrl: null }
              })),
              pageInfo: { hasNextPage: end < total, endCursor: `cursor-${end}` }
            }
          }
        }
      }
    }
  )
}

describe('Linear issue comments past the first page', () => {
  beforeEach(() => {
    rawRequest.mockReset()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  it('returns every comment, oldest first', async () => {
    serveComments(70)
    const comments = await getIssueComments('issue-1')
    expect(comments).toHaveLength(70)
    expect(comments[0]?.body).toBe('comment 0')
    expect(comments.at(-1)?.body).toBe('comment 69')
    expect(rawRequest).toHaveBeenCalledTimes(2)
  })

  it('reads 50 comments in one request', async () => {
    serveComments(50)
    expect(await getIssueComments('issue-1')).toHaveLength(50)
    expect(rawRequest).toHaveBeenCalledTimes(1)
  })

  it('stops at the issue-context comment cap', async () => {
    serveComments(LINEAR_COMMENTS_CAP + 30)
    const comments = await getIssueComments('issue-1')
    expect(comments).toHaveLength(LINEAR_COMMENTS_CAP)
    expect(rawRequest).toHaveBeenCalledTimes(LINEAR_COMMENTS_CAP / 50)
  })

  it('keeps the pages already read, oldest first, when a later page fails', async () => {
    serveComments(120, { failAfter: 'cursor-100' })
    const comments = await getIssueComments('issue-1')
    expect(comments).toHaveLength(100)
    expect(comments[0]?.body).toBe('comment 20')
    expect(comments.at(-1)?.body).toBe('comment 119')
    expect(rawRequest).toHaveBeenCalledTimes(3)
  })
})
