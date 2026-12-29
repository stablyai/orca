import { afterEach, expect, it } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { createLinearClient } from '../requests/linear-sdk'
import { readLinearIssueDetail } from './linear-issue-detail'

afterEach(() => setMainHttpClient(null))

const child = (number: number) => ({
  id: `child-${number}`,
  identifier: `ENG-${number}`,
  title: `Task ${number}`,
  url: `https://linear.app/example/issue/ENG-${number}`
})
const firstChildren = Array.from({ length: 50 }, (_, index) => child(index + 1))

function childrenReply(
  nodes: ReturnType<typeof child>[],
  endCursor: string,
  hasNextPage: boolean,
  withPosition = false
) {
  const issue = {
    id: 'parent',
    updatedAt: '2026-01-01T00:00:00Z',
    // Like Linear, answer only the fields the query selects.
    state: {
      name: 'QA',
      type: 'started',
      color: '#f2c94c',
      ...(withPosition ? { position: 3 } : {})
    },
    children: { nodes, pageInfo: { hasNextPage, endCursor } }
  }
  return Response.json({ data: { issue } })
}

function readDetail(secondPage: (controller: AbortController) => Response) {
  const controller = new AbortController()
  setMainHttpClient({
    fetch: async (_url, init) => {
      const { query, variables } = JSON.parse(String(init?.body))
      if (variables.after === undefined) {
        const position = variables.includeDrawerFields && /state[^}]*position/.test(query)
        return childrenReply(firstChildren, 'c50', true, position)
      }
      expect(variables).toEqual({ id: 'parent', first: 50, after: 'c50' })
      return secondPage(controller)
    },
    proxySession: () => null
  })
  const credential = { apiKey: 'test' }
  return readLinearIssueDetail(
    {
      client: createLinearClient({
        ...credential,
        apiUrl: 'http://127.0.0.1:9/graphql',
        signal: controller.signal
      }),
      credential,
      workspace: {
        id: 'w',
        organizationId: 'org',
        organizationName: 'Example',
        displayName: 'Sam',
        email: null
      }
    },
    'parent'
  )
}

const partial = (extensions = {}) =>
  Response.json({
    data: { issue: { children: null } },
    errors: [{ message: 'Children unavailable', path: ['issue', 'children'], extensions }]
  })

it('reads sub-issues past the first page', async () => {
  const issue = await readDetail(() => childrenReply([child(51)], 'c51', false))
  expect(issue?.subIssues).toEqual([...firstChildren, child(51)])
  // A failed status write rolls the list item back to this state.
  expect(issue?.state).toEqual({ name: 'QA', type: 'started', color: '#f2c94c', position: 3 })
})

it.each([
  [
    'network error',
    () => {
      throw new Error('fetch failed')
    }
  ],
  ['rate limit', () => Response.json({}, { status: 429 })],
  ['partial GraphQL error', () => partial()]
])('keeps the issue and its first sub-issues after a page-two %s', async (_name, secondPage) => {
  const issue = await readDetail(secondPage)
  expect(issue).toMatchObject({ id: 'parent', subIssues: firstChildren })
})

it('propagates a page-two auth failure or cancellation', async () => {
  await expect(readDetail(() => partial({ type: 'AuthenticationError' }))).rejects.toMatchObject({
    name: 'AuthenticationLinearError'
  })
  await expect(
    readDetail((controller) => {
      controller.abort()
      return partial()
    })
  ).rejects.toMatchObject({ name: 'AbortError' })
})
