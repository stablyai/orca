import { afterEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { createLinearClient } from '../requests/linear-sdk'
import { listMcpIssues } from './mcp-issue-list'

vi.mock('../accounts/linear-account-client', () => {
  const workspace = { id: 'workspace-1', organizationName: 'Orca' }
  return {
    isAuthError: () => false,
    getStatus: async () => ({ workspaces: [workspace] }),
    getClients: async () => [
      { workspace, client: createLinearClient({ apiUrl: 'http://127.0.0.1:9/graphql' }) }
    ]
  }
})

function mockIssuePages(): number[] {
  const requestedPageSizes: number[] = []
  const issues = Array.from({ length: 203 }, (_, index) => ({
    id: String(index + 1),
    identifier: `ENG-${index + 1}`,
    title: 'Issue',
    url: `https://linear.app/orca/issue/ENG-${index + 1}`
  }))
  setMainHttpClient({
    fetch: async (_url, init) => {
      const { first, after } = JSON.parse(String(init?.body)).variables
      if (!Number.isInteger(first) || first < 1) {
        return Response.json({ errors: [{ message: `Invalid issue page size: ${first}` }] })
      }
      requestedPageSizes.push(first)
      // ISSUE_FIELDS requests labels(first: 50) for each issue.
      if (first * 50 > 10_000) {
        return Response.json({ errors: [{ message: 'Query complexity exceeds 10,000' }] })
      }
      const start = Number(after ?? 0)
      const nodes = issues.slice(start, start + first)
      const end = start + nodes.length
      const pageInfo = { hasNextPage: end < issues.length, endCursor: String(end) }
      return Response.json({ data: { issues: { nodes, pageInfo } } })
    },
    proxySession: () => null
  })
  return requestedPageSizes
}

afterEach(() => setMainHttpClient(null))

function expectPageBoundaries(ids: string[]): void {
  expect(ids[0]).toBe('1')
  expect(ids.slice(49, 51)).toEqual(['50', '51'])
  expect(ids.slice(99, 101)).toEqual(['100', '101'])
  expect(ids.slice(149, 151)).toEqual(['150', '151'])
  expect(ids.slice(199, 201)).toEqual(['200', '201'])
}

it('reads all issues in complexity-safe pages when no limit is supplied', async () => {
  const requestedPageSizes = mockIssuePages()
  const result = await listMcpIssues({})

  const ids = result.issues.map((issue) => issue.id)
  expect(ids).toHaveLength(203)
  expectPageBoundaries(ids)
  expect(ids.at(-1)).toBe('203')
  expect(Math.max(...requestedPageSizes)).toBeLessThanOrEqual(50)
  expect(result.truncated).toBe(false)
  expect(result.meta).toMatchObject({ limit: null, returned: 203, hasMore: false })
  expect(result.meta.nextCursor).toBeUndefined()
})

it('stops at the requested total mid-page and resumes without skipping issues', async () => {
  const requestedPageSizes = mockIssuePages()
  const result = await listMcpIssues({ limit: 201 })

  const ids = result.issues.map((issue) => issue.id)
  expect(ids).toHaveLength(201)
  expectPageBoundaries(ids)
  expect(ids.at(-1)).toBe('201')
  expect(result.truncated).toBe(true)
  expect(result.meta).toMatchObject({ limit: 201, returned: 201, hasMore: true })

  const rest = await listMcpIssues({ cursor: result.meta.nextCursor })
  expect(Math.max(...requestedPageSizes)).toBeLessThanOrEqual(50)
  expect(rest.issues.map((issue) => issue.id)).toEqual(['202', '203'])
  expect(rest.truncated).toBe(false)
  expect(rest.meta).toMatchObject({ returned: 2, hasMore: false })
  expect(rest.meta.nextCursor).toBeUndefined()
})
