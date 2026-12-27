import { describe, expect, it, vi } from 'vitest'

const rawRequest = vi.fn()

vi.mock('../accounts/linear-account-client', () => ({
  getStatus: vi.fn(async () => ({ workspaces: [{ id: 'ws-1', organizationName: 'Acme' }] })),
  getClients: vi.fn(async () => [
    {
      workspace: { id: 'ws-1', organizationName: 'Acme' },
      client: { client: { rawRequest } }
    }
  ])
}))

import { listMcpIssues } from './mcp-issue-list'

describe('listMcpIssues stalled cursor guard', () => {
  it('breaks without duplicating rows and marks result truncated without cursor when Linear repeats endCursor', async () => {
    rawRequest.mockReset()
    rawRequest.mockResolvedValue({
      data: {
        issues: {
          nodes: [
            {
              id: 'i1',
              identifier: 'ENG-1',
              title: 'Test',
              url: 'https://linear.app/acme/issue/ENG-1',
              priority: 0,
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
              state: { id: 's1', name: 'Todo', type: 'unstarted' },
              team: { id: 't1', key: 'ENG', name: 'Engineering' },
              assignee: null,
              labels: { nodes: [] }
            }
          ],
          pageInfo: { hasNextPage: true, endCursor: 'stuck-cursor' }
        }
      }
    })

    const result = await listMcpIssues({ limit: 500 })

    expect(rawRequest).toHaveBeenCalledTimes(2)
    expect(result.issues).toHaveLength(1)
    expect(result.truncated).toBe(true)
    expect(result.meta.hasMore).toBe(true)
    expect(result.meta.nextCursor).toBeUndefined()
  })
})
