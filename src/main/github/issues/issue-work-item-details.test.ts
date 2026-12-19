import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { getIssueBodyAndComments, getIssueDetailsViaGraphQL } from './issue-work-item-details'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ghExecFileAsync: vi.fn()
}))
vi.mock('../api/rate-limit', () => ({
  noteRepositoryRateLimitSpend: vi.fn(),
  repositoryRateLimitGuard: () => ({ blocked: false })
}))

const repo = { owner: 'acme', repo: 'demo', host: 'github.com' }

function makeTimestamp(id: number): string {
  return new Date(Date.UTC(2026, 11, 1, 0, 0, id)).toISOString()
}

function makeGraphQLComment(id: number) {
  return {
    databaseId: id,
    body: `Comment ${id}`,
    bodyHTML: `<p>Comment ${id}</p>`,
    createdAt: makeTimestamp(id),
    url: `https://github.com/acme/demo/issues/42#issuecomment-${id}`,
    viewerDidAuthor: false,
    author: { login: 'octocat', avatarUrl: 'https://avatars.githubusercontent.com/u/1?v=4' }
  }
}

function makeRestComment(id: number) {
  return {
    id,
    user: { login: 'octocat', avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4' },
    body: `REST Comment ${id}`,
    body_html: `<p>REST Comment ${id}</p>`,
    created_at: makeTimestamp(id),
    html_url: `https://github.com/acme/demo/issues/42#issuecomment-${id}`
  }
}

function makeIssuePayload(
  comments: ReturnType<typeof makeGraphQLComment>[],
  pageInfo?: { hasNextPage: boolean; endCursor?: string | number | null }
) {
  const issue = {
    body: 'Issue body',
    bodyHTML: '<p>Issue body</p>',
    assignees: { nodes: [] },
    participants: { nodes: [] },
    comments: { ...(pageInfo ? { pageInfo } : {}), nodes: comments }
  }
  return { stdout: JSON.stringify({ data: { repository: { issue } } }), stderr: '' }
}

function makeCommentsPagePayload(
  comments: ReturnType<typeof makeGraphQLComment>[],
  pageInfo?: { hasNextPage: boolean; endCursor?: string | number | null }
) {
  const issue = { comments: { ...(pageInfo ? { pageInfo } : {}), nodes: comments } }
  return { stdout: JSON.stringify({ data: { repository: { issue } } }), stderr: '' }
}

function isTimelineArgs(args: string[]): boolean {
  return args.some((arg) => arg.includes('/timeline'))
}

function isGraphqlArgs(args: string[]): boolean {
  return args[0] === 'api' && args[1] === 'graphql'
}

function getGraphqlCursor(args: string[]): string | undefined {
  const afterArg = args.find((arg) => arg.startsWith('after='))
  return afterArg ? afterArg.slice('after='.length) : undefined
}

beforeEach(() => {
  vi.mocked(ghExecFileAsync).mockReset()
})

describe('getIssueDetailsViaGraphQL', () => {
  it('returns comments for a single-page issue without continuation queries (fresh: false)', async () => {
    vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
      if (isTimelineArgs(args)) {
        return { stdout: '[]', stderr: '' }
      }
      if (isGraphqlArgs(args) && !getGraphqlCursor(args)) {
        return makeIssuePayload([makeGraphQLComment(1), makeGraphQLComment(2)], {
          hasNextPage: false,
          endCursor: 'cursor-1'
        })
      }
      throw new Error(`Unexpected gh call: ${args.join(' ')}`)
    })

    const details = await getIssueDetailsViaGraphQL('/repo', 42, repo, null, {}, false, false)

    expect(details).not.toBeNull()
    expect(details?.comments.map((c) => c.id)).toEqual([1, 2])
    expect(details?.comments.map((c) => c.createdAt)).toEqual([makeTimestamp(1), makeTimestamp(2)])
  })

  it('paginates comments past 100 on normal open (fresh: false) in chronological order', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => makeGraphQLComment(i + 1))
    const page2 = [makeGraphQLComment(101), makeGraphQLComment(102)]

    vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
      if (isTimelineArgs(args)) {
        return { stdout: '[]', stderr: '' }
      }
      if (isGraphqlArgs(args)) {
        const cursor = getGraphqlCursor(args)
        if (!cursor) {
          return makeIssuePayload(page1, { hasNextPage: true, endCursor: 'cursor-page-1' })
        }
        if (cursor === 'cursor-page-1') {
          return makeCommentsPagePayload(page2, { hasNextPage: false, endCursor: 'cursor-page-2' })
        }
      }
      throw new Error(`Unexpected gh call: ${args.join(' ')}`)
    })

    const details = await getIssueDetailsViaGraphQL('/repo', 42, repo, null, {}, false, false)
    const expectedIds = Array.from({ length: 102 }, (_, i) => i + 1)

    expect(details).not.toBeNull()
    expect(details?.comments.map((c) => c.id)).toEqual(expectedIds)
    expect(details?.comments.map((c) => c.body)).toEqual(expectedIds.map((id) => `Comment ${id}`))
    expect(details?.comments.map((c) => c.createdAt)).toEqual(expectedIds.map(makeTimestamp))
  })

  it('paginates comments past 100 via GraphQL when fresh: true without REST fallback', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => makeGraphQLComment(i + 1))
    const page2 = [makeGraphQLComment(101)]

    vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
      if (isTimelineArgs(args)) {
        return { stdout: '[]', stderr: '' }
      }
      if (isGraphqlArgs(args)) {
        const cursor = getGraphqlCursor(args)
        if (!cursor) {
          return makeIssuePayload(page1, { hasNextPage: true, endCursor: 'cursor-1' })
        }
        if (cursor === 'cursor-1') {
          return makeCommentsPagePayload(page2, { hasNextPage: false, endCursor: 'cursor-2' })
        }
      }
      throw new Error(`Unexpected gh call: ${args.join(' ')}`)
    })

    const details = await getIssueDetailsViaGraphQL('/repo', 42, repo, null, {}, false, true)
    const expectedIds = Array.from({ length: 101 }, (_, i) => i + 1)

    expect(details).not.toBeNull()
    expect(details?.comments.map((c) => c.id)).toEqual(expectedIds)
    expect(details?.comments.map((c) => c.body)).toEqual(expectedIds.map((id) => `Comment ${id}`))
    expect(details?.comments.map((c) => c.createdAt)).toEqual(expectedIds.map(makeTimestamp))
  })

  const firstComment = [makeGraphQLComment(1)]
  const nextComment = [makeGraphQLComment(2)]
  const firstResponse = (endCursor: string | number | null, hasNextPage = true) =>
    makeIssuePayload(firstComment, { hasNextPage, endCursor })
  const firstPage = firstResponse('cursor-1')
  const terminalPage = makeCommentsPagePayload([makeGraphQLComment(3)], { hasNextPage: false })
  const numericPage = makeCommentsPagePayload(nextComment, { hasNextPage: true, endCursor: 42 })
  const numericLastPage = makeCommentsPagePayload(nextComment, {
    hasNextPage: false,
    endCursor: 42
  })

  function mockGraphqlPages(...pages: ReturnType<typeof makeIssuePayload>[]): void {
    vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
      if (isTimelineArgs(args)) {
        return { stdout: '', stderr: '' }
      }
      const response = pages.shift()
      if (isGraphqlArgs(args) && response) {
        return response
      }
      throw new Error(`Unexpected gh call: ${args.join(' ')}`)
    })
  }

  it.each([false, true])(
    'returns null when a continuation page omits pageInfo (fresh: %s)',
    async (fresh) => {
      mockGraphqlPages(firstPage, makeCommentsPagePayload(nextComment))
      const details = await getIssueDetailsViaGraphQL('/repo', 42, repo, null, {}, false, fresh)
      expect(details).toBeNull()
    }
  )

  it.each([
    ['missing on the first page', [firstResponse(null), terminalPage]],
    ['empty on the first page', [firstResponse(''), terminalPage]],
    ['numeric on the first page', [firstResponse(42), terminalPage]],
    ['numeric before the last page', [firstPage, numericPage, terminalPage]],
    ['numeric on the only page', [firstResponse(42, false)]],
    ['numeric on the last page', [firstPage, numericLastPage]]
  ])('rejects an endCursor that is %s', async (_, responses) => {
    mockGraphqlPages(...responses)

    const details = await getIssueDetailsViaGraphQL('/repo', 42, repo, null, {}, false, false)
    expect(details).toBeNull()
  })

  it('returns null without looping when endCursor repeats', async () => {
    const pageInfo = { hasNextPage: true, endCursor: 'stuck-cursor' }
    mockGraphqlPages(
      makeIssuePayload(firstComment, pageInfo),
      makeCommentsPagePayload(nextComment, pageInfo),
      terminalPage
    )

    const details = await getIssueDetailsViaGraphQL('/repo', 42, repo, null, {}, false, false)
    expect(details).toBeNull()
  })

  it('returns null when a continuation page fails', async () => {
    vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
      if (isGraphqlArgs(args)) {
        if (!getGraphqlCursor(args)) {
          return makeIssuePayload([makeGraphQLComment(1)], {
            hasNextPage: true,
            endCursor: 'cursor-1'
          })
        }
        throw new Error('network timeout')
      }
      throw new Error(`Unexpected gh call: ${args.join(' ')}`)
    })

    const details = await getIssueDetailsViaGraphQL('/repo', 42, repo, null, {}, false, false)
    expect(details).toBeNull()
  })
})

describe('getIssueBodyAndComments', () => {
  const read = (fresh = false) => getIssueBodyAndComments('/repo', 42, repo, null, {}, fresh)
  const makePage = (page: number, size = 100) =>
    Array.from({ length: size }, (_, i) => makeRestComment((page - 1) * 100 + i + 1))

  function mockRestPages(readPage: (page: number) => ReturnType<typeof makeRestComment>[]): void {
    const commentsEndpoint = /^repos\/acme\/demo\/issues\/42\/comments\?per_page=100&page=(\d+)$/
    vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
      const endpoint = args.at(-1) ?? ''
      if (endpoint === 'repos/acme/demo/issues/42') {
        return { stdout: '{"body":"Issue body"}', stderr: '' }
      }
      if (isTimelineArgs(args) || args.includes('user')) {
        return { stdout: '', stderr: '' }
      }
      const page = commentsEndpoint.exec(endpoint)
      if (!page || args.includes('--paginate') || args.includes('--slurp')) {
        throw new Error(`Unexpected gh call: ${args.join(' ')}`)
      }
      return { stdout: JSON.stringify(readPage(Number(page[1]))), stderr: '' }
    })
  }

  it('returns ordered REST comments through the first short page', async () => {
    mockRestPages((page) => makePage(page, page === 2 ? 2 : 100))
    const { body, comments } = await read()
    const expectedIds = Array.from({ length: 102 }, (_, i) => i + 1)
    expect(body).toBe('Issue body')
    expect(comments.map((c) => c.id)).toEqual(expectedIds)
    expect(comments.map((c) => c.body)).toEqual(expectedIds.map((id) => `REST Comment ${id}`))
    expect(comments.map((c) => c.createdAt)).toEqual(expectedIds.map(makeTimestamp))
  })

  it.each([5000, 5001])('reads all %i REST comments in both modes', async (count) => {
    mockRestPages((page) => makePage(page, page < 51 ? 100 : count - 5000))
    const result = await read()
    expect(result.body).toBe('Issue body')
    expect(result.comments.length).toBe(count)
    expect(result.comments.map((c) => c.id)).toEqual(Array.from({ length: count }, (_, i) => i + 1))
    expect(await read(true)).toEqual(result)
  })

  it('preserves earlier REST results on a failed continuation and throws for fresh reads', async () => {
    mockRestPages((page) => {
      if (page > 1) {
        throw new Error('network timeout')
      }
      return makePage(page)
    })
    const result = await read()
    expect(result.body).toBe('Issue body')
    expect(result.comments.map((c) => c.id)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1))
    await expect(read(true)).rejects.toThrow('network timeout')
  })
})
