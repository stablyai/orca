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

afterEach(() => {
  vi.useRealTimers()
  setMainHttpClient(null)
})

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

it('aborts a slow second page at the deadline and returns already-loaded issues with a resume cursor', async () => {
  vi.useFakeTimers()
  let aborted = false
  let calls = 0
  setMainHttpClient({
    fetch: async (_url, init) => {
      calls += 1
      const { after } = JSON.parse(String(init?.body)).variables
      if (!after) {
        return Response.json({
          data: {
            issues: {
              nodes: [
                {
                  id: '1',
                  identifier: 'ENG-1',
                  title: 'First issue',
                  url: 'https://linear.app/orca/issue/ENG-1'
                }
              ],
              pageInfo: { hasNextPage: true, endCursor: 'cursor-page-2' }
            }
          }
        })
      }
      return await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        if (signal?.aborted) {
          aborted = true
          reject(signal.reason)
          return
        }
        signal?.addEventListener(
          'abort',
          () => {
            aborted = true
            reject(signal.reason)
          },
          { once: true }
        )
      })
    },
    proxySession: () => null
  })

  const pending = listMcpIssues({})
  await vi.advanceTimersByTimeAsync(20_000)
  const result = await pending

  expect(calls).toBe(2)
  expect(aborted).toBe(true)
  expect(result.issues.map((issue) => issue.identifier)).toEqual(['ENG-1'])
  expect(result.truncated).toBe(true)
  expect(result.meta.hasMore).toBe(true)
  expect(result.meta.nextCursor).toBeDefined()
})

it('fails with linear_timeout when the first page hangs past the deadline', async () => {
  vi.useFakeTimers()
  let aborted = false
  setMainHttpClient({
    fetch: async (_url, init) =>
      await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        if (signal?.aborted) {
          aborted = true
          reject(signal.reason)
          return
        }
        signal?.addEventListener(
          'abort',
          () => {
            aborted = true
            reject(signal.reason)
          },
          { once: true }
        )
      }),
    proxySession: () => null
  })

  const pending = listMcpIssues({}).catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(20_000)
  const error = await pending

  expect(aborted).toBe(true)
  expect(error).toMatchObject({ code: 'linear_timeout' })
})
