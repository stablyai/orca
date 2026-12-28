import { afterEach, expect, it } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { createLinearClient } from '../requests/linear-sdk'
import { readLinearIssueDetail } from './linear-issue-detail'

afterEach(() => setMainHttpClient(null))

function child(number: number) {
  return {
    id: `child-${number}`,
    identifier: `ENG-${number}`,
    title: `Task ${number}`,
    url: `https://linear.app/example/issue/ENG-${number}`
  }
}

type ChildPage = {
  after?: string
  nodes: ReturnType<typeof child>[]
  hasNextPage: boolean
  endCursor: string | null
}

function readDetail(
  ...pages: (ChildPage | { after: string; respond: (controller: AbortController) => Response })[]
) {
  const controller = new AbortController()
  setMainHttpClient({
    fetch: async (_url, init) => {
      const { query, variables } = JSON.parse(String(init?.body))
      const page = pages.shift()
      if (!page) {
        return new Response('Unexpected Linear issue page', { status: 400 })
      }
      expect.soft(variables.id).toBe('parent')
      expect.soft(variables.after).toBe(page.after)
      expect
        .soft(query)
        .toMatch(/\bchildren\s*\([^)]*\)[\s\S]*?\bpageInfo\s*\{\s*hasNextPage\s+endCursor\s*\}/)
      if (page.after !== undefined) {
        expect.soft(query).toMatch(/\bchildren\s*\([^)]*\bafter\s*:\s*\$after\b/)
      }
      if ('respond' in page) {
        return page.respond(controller)
      }
      const { nodes, hasNextPage, endCursor } = page
      const issue = {
        id: 'parent',
        updatedAt: '2026-01-01T00:00:00Z',
        children: { nodes, pageInfo: { hasNextPage, endCursor } }
      }
      return Response.json({ data: { issue } })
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

const firstPage = {
  nodes: Array.from({ length: 25 }, (_, i) => child(i + 1)),
  hasNextPage: true,
  endCursor: 'c25'
}

it('keeps the 26th sub-issue in order without repeating an overlapping child', async () => {
  const issue = await readDetail(firstPage, {
    after: 'c25',
    nodes: [child(25), child(26)],
    hasNextPage: false,
    endCursor: 'c26'
  })

  expect(issue?.subIssues?.map(({ identifier }) => identifier)).toEqual([
    'ENG-1',
    'ENG-2',
    'ENG-3',
    'ENG-4',
    'ENG-5',
    'ENG-6',
    'ENG-7',
    'ENG-8',
    'ENG-9',
    'ENG-10',
    'ENG-11',
    'ENG-12',
    'ENG-13',
    'ENG-14',
    'ENG-15',
    'ENG-16',
    'ENG-17',
    'ENG-18',
    'ENG-19',
    'ENG-20',
    'ENG-21',
    'ENG-22',
    'ENG-23',
    'ENG-24',
    'ENG-25',
    'ENG-26'
  ])
})

it('keeps all 25 sub-issues when the terminal page is empty', async () => {
  const issue = await readDetail(firstPage, {
    after: 'c25',
    nodes: [],
    hasNextPage: false,
    endCursor: null
  })

  expect(issue?.subIssues).toHaveLength(25)
  expect(issue?.subIssues?.[0]?.identifier).toBe('ENG-1')
  expect(issue?.subIssues?.at(-1)?.identifier).toBe('ENG-25')
})

function readWithSecondPage(respond: (controller: AbortController) => Response) {
  return readDetail(firstPage, { after: 'c25', respond })
}

it.each([500, 429])('preserves the parent when page two returns HTTP %i', async (status) => {
  await expect(readWithSecondPage(() => new Response(null, { status }))).resolves.toMatchObject({
    id: 'parent',
    updatedAt: '2026-01-01T00:00:00.000Z',
    subIssues: undefined
  })
})

it('preserves the parent on a page-two network failure', async () => {
  await expect(
    readWithSecondPage(() => {
      throw new TypeError('fetch failed')
    })
  ).resolves.toMatchObject({ id: 'parent', subIssues: undefined })
})

it('drops incomplete children on a page-two relation error but propagates auth and cancellation', async () => {
  const partial = {
    data: { issue: { children: null } },
    errors: [{ message: 'Children unavailable', path: ['issue', 'children'] }]
  }

  await expect(readWithSecondPage(() => Response.json(partial))).resolves.toMatchObject({
    id: 'parent',
    updatedAt: '2026-01-01T00:00:00.000Z',
    subIssues: undefined
  })

  await expect(
    readWithSecondPage(() =>
      Response.json({
        data: partial.data,
        errors: [{ ...partial.errors[0], extensions: { type: 'AuthenticationError' } }]
      })
    )
  ).rejects.toMatchObject({ name: 'AuthenticationLinearError' })

  await expect(
    readWithSecondPage((controller) => {
      controller.abort()
      return Response.json(partial)
    })
  ).rejects.toMatchObject({ name: 'AbortError' })

  await expect(
    readWithSecondPage(() => {
      throw new DOMException('Request aborted', 'AbortError')
    })
  ).rejects.toMatchObject({ name: 'AbortError' })
})
