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

function mockIssuePages(): void {
  const issues = Array.from({ length: 303 }, (_, index) => ({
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
}

afterEach(() => setMainHttpClient(null))

it('pages below the complexity limit and resumes from the cursor without losing or repeating issues', async () => {
  mockIssuePages()
  const bounded = await listMcpIssues({ limit: 201 })
  expect(bounded.issues).toHaveLength(201)
  expect(bounded.meta).toMatchObject({ limit: 201, returned: 201, hasMore: true })

  const rest = await listMcpIssues({ cursor: bounded.meta.nextCursor })
  expect(rest.meta).toMatchObject({ limit: null, returned: 102, hasMore: false })
  expect(rest.meta.nextCursor).toBeUndefined()
  expect([...bounded.issues, ...rest.issues].map((issue) => Number(issue.id))).toEqual(
    Array.from({ length: 303 }, (_, index) => index + 1)
  )
})
