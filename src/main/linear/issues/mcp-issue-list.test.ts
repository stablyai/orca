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
      const { query, variables } = JSON.parse(String(init?.body))
      const { first, after } = variables
      if (!Number.isInteger(first) || first < 1) {
        return Response.json({ errors: [{ message: `Invalid issue page size: ${first}` }] })
      }
      // Highest cost per issue that Linear's docs allow, without and with relations.
      if (first * (query.includes('inverseRelations') ? 241 : 182) > 10_000) {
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

it.each([false, true])(
  'pages below the complexity limit and resumes from the cursor without losing or repeating issues (relations: %s)',
  async (relations) => {
    mockIssuePages()
    const bounded = await listMcpIssues({ limit: 201, relations })
    expect(bounded.issues).toHaveLength(201)
    expect(bounded.meta).toMatchObject({ limit: 201, returned: 201, hasMore: true })

    const rest = await listMcpIssues({ cursor: bounded.meta.nextCursor, relations })
    expect(rest.meta).toMatchObject({ limit: null, returned: 102, hasMore: false })
    expect(rest.meta.nextCursor).toBeUndefined()
    expect([...bounded.issues, ...rest.issues].map((issue) => Number(issue.id))).toEqual(
      Array.from({ length: 303 }, (_, index) => index + 1)
    )
  }
)

it('marks an issue whose links were cut off in either direction, and only that issue', async () => {
  const links = (count: number, side: 'issue' | 'relatedIssue') =>
    Array.from({ length: count }, (_, index) => ({
      id: `${side}-${index + 1}`,
      type: 'blocks',
      [side]: { id: `${index + 1}`, identifier: `OPS-${index + 1}`, title: 'Link', url: 'u' }
    }))
  setMainHttpClient({
    fetch: async (_url, init) => {
      const { query } = JSON.parse(String(init?.body))
      const page = (field: string, nodes: unknown[]) => {
        const first = Number(new RegExp(`\\b${field}\\(first: (\\d+)\\)`).exec(query)?.[1] ?? 0)
        return { nodes: nodes.slice(0, first), pageInfo: { hasNextPage: nodes.length > first } }
      }
      const issue = (id: string, outbound: number, inbound: number) => ({
        id,
        identifier: `ENG-${id}`,
        title: 'Issue',
        url: 'u',
        relations: page('relations', links(outbound, 'relatedIssue')),
        inverseRelations: page('inverseRelations', links(inbound, 'issue'))
      })
      const nodes = [issue('1', 5, 5), issue('2', 9, 0), issue('3', 0, 9)]
      return Response.json({ data: { issues: { nodes, pageInfo: { hasNextPage: false } } } })
    },
    proxySession: () => null
  })

  const { issues } = await listMcpIssues({ relations: true })
  expect(issues.map((issue) => issue.relationsMeta)).toEqual([
    { returned: 10, cap: 16, capReached: false, hasMore: false },
    { returned: 8, cap: 16, capReached: true, hasMore: true },
    { returned: 8, cap: 16, capReached: true, hasMore: true }
  ])
  expect(issues[0].relations?.[0]).toMatchObject({
    direction: 'outbound',
    relationship: 'blocks',
    relatedIssue: { identifier: 'OPS-1' }
  })
  expect(issues[0].relations?.[5]).toMatchObject({
    direction: 'inbound',
    relationship: 'blockedBy',
    relatedIssue: { identifier: 'OPS-1' }
  })
})
