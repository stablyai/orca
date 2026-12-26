import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { keepKnownReviewThreads } from '../../../../shared/github/comments/keep-known-review-threads'
import { getPRComments, PartialPRCommentsError } from './get-pr-comments'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ghExecFileAsync: vi.fn()
}))
vi.mock('../../repositories/github-api-repository', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolveGitHubRepoExecution: async () => ({
    ownerRepo: { owner: 'acme', repo: 'widgets', host: 'github.com' },
    ghOptions: {}
  })
}))

const pageInfo = { hasNextPage: false, endCursor: null }
const url = 'https://github.com/acme/widgets/pull/3#discussion_r1'
const createdAt = '2026-01-01T00:00:00Z'
const reviewThread = {
  id: 'thread-1',
  isResolved: true,
  line: 7,
  startLine: null,
  originalLine: 7,
  originalStartLine: null,
  diffSide: 'RIGHT',
  startDiffSide: null,
  comments: {
    nodes: [
      {
        id: 'comment-1',
        databaseId: 1,
        author: null,
        body: 'Rename this',
        createdAt,
        url,
        path: 'src/a.ts'
      }
    ],
    pageInfo
  }
}
const pullRequest = {
  comments: { nodes: [], pageInfo },
  reviews: { nodes: [], pageInfo },
  reviewThreads: { nodes: [reviewThread], pageInfo }
}
const badGateway = Object.assign(new Error('gh: HTTP 502'), { stdout: '', stderr: 'HTTP 502' })

it('never reports a review comment as gone when GitHub does not answer', async () => {
  const gh = vi.mocked(ghExecFileAsync)
  gh.mockResolvedValue({
    stdout: JSON.stringify({ data: { repository: { pullRequest } } }),
    stderr: ''
  })
  const loaded = await getPRComments('/repo', 3)
  const thread = { id: 1, threadId: 'thread-1', isResolved: true, path: 'src/a.ts', line: 7 }
  expect(loaded).toMatchObject([thread])

  gh.mockImplementation(async (args) => {
    if (args.includes('graphql')) {
      throw badGateway
    }
    const row = {
      id: 1,
      user: null,
      body: 'Rename this, please',
      created_at: createdAt,
      html_url: url,
      path: 'src/a.ts',
      line: 7
    }
    const isReviewComments = args.some((arg) => arg.includes('pulls/3/comments'))
    return { stdout: JSON.stringify(isReviewComments ? [row] : []), stderr: '' }
  })
  const reread = await getPRComments('/repo', 3)
  expect(reread).toMatchObject([{ id: 1, path: 'src/a.ts', line: 7 }])
  expect(keepKnownReviewThreads(reread, loaded)).toMatchObject([
    { ...thread, body: 'Rename this, please' }
  ])

  gh.mockRejectedValue(badGateway)
  await expect(getPRComments('/repo', 3)).rejects.toThrow('GitHub conversation could not be read')
})

it('reads the review comments that GraphQL left out next to the threads it returned', async () => {
  const partial = {
    ...pullRequest,
    reviewThreads: { nodes: [reviewThread, null], pageInfo }
  }
  const errors = [{ path: ['repository', 'pullRequest', 'reviewThreads', 'nodes', 1] }]
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    if (args.includes('graphql')) {
      throw Object.assign(new Error('gh: partial answer'), {
        stdout: JSON.stringify({ data: { repository: { pullRequest: partial } }, errors }),
        stderr: ''
      })
    }
    const rows = [1, 2].map((id) => ({
      id,
      user: null,
      body: 'Rename this',
      created_at: createdAt,
      html_url: url,
      path: 'src/a.ts',
      line: 7
    }))
    return { stdout: JSON.stringify(rows), stderr: '' }
  })

  const comments = await getPRComments('/repo', 3)
  expect(comments).toHaveLength(2)
  expect(comments).toMatchObject([{ id: 1, threadId: 'thread-1', isResolved: true }, { id: 2 }])
})

it('carries the comments it read only when a whole source is missing', async () => {
  const issueRows = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      id: index + 1,
      user: null,
      body: 'Looks good',
      created_at: createdAt,
      html_url: url
    }))
  const answerIssueComments = (rows: ReturnType<typeof issueRows>) =>
    vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
      const endpoint = args.find((arg) => arg.startsWith('repos/')) ?? ''
      if (!endpoint.includes('issues/3/comments') || endpoint.includes('&page=')) {
        throw badGateway
      }
      return { stdout: JSON.stringify(rows), stderr: '' }
    })

  answerIssueComments(issueRows(2))
  const missingSource = await getPRComments('/repo', 3).catch((error: unknown) => error)
  expect(missingSource).toBeInstanceOf(PartialPRCommentsError)
  expect(missingSource).toMatchObject({ comments: [{ id: 1 }, { id: 2 }] })

  answerIssueComments(issueRows(100))
  const missingPage = await getPRComments('/repo', 3).catch((error: unknown) => error)
  expect(missingPage).toBeInstanceOf(Error)
  expect(missingPage).not.toBeInstanceOf(PartialPRCommentsError)
})

it('falls back to Markdown body on paginated review thread replies only when bodyHTML fails beside a string body', async () => {
  const paginatedThread = {
    ...reviewThread,
    comments: {
      ...reviewThread.comments,
      pageInfo: { hasNextPage: true, endCursor: 'cursor-1' }
    }
  }
  const mockReplyPage = (body: string | null, path: (string | number)[]) => {
    vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
      if (args.includes('threadId=thread-1')) {
        throw Object.assign(new Error('gh: partial answer'), {
          stdout: JSON.stringify({
            data: {
              node: {
                ...reviewThread,
                comments: {
                  nodes: [
                    {
                      id: 'comment-2',
                      databaseId: 2,
                      author: null,
                      body,
                      bodyHTML: null,
                      createdAt,
                      url,
                      path: 'src/a.ts'
                    }
                  ],
                  pageInfo
                }
              }
            },
            errors: [{ path }]
          }),
          stderr: ''
        })
      }
      return {
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                ...pullRequest,
                reviewThreads: { nodes: [paginatedThread], pageInfo }
              }
            }
          }
        }),
        stderr: ''
      }
    })
  }

  mockReplyPage('Follow-up reply', ['node', 'comments', 'nodes', 0, 'bodyHTML'])
  expect(await getPRComments('/repo', 3)).toMatchObject([
    { id: 1, threadId: 'thread-1', body: 'Rename this' },
    { id: 2, threadId: 'thread-1', body: 'Follow-up reply' }
  ])

  const incompleteReplies = {
    message: 'GitHub conversation pagination failed',
    cause: expect.objectContaining({ message: 'Incomplete GitHub review thread replies' })
  }
  mockReplyPage(null, ['node', 'comments', 'nodes', 0, 'bodyHTML'])
  await expect(getPRComments('/repo', 3)).rejects.toMatchObject(incompleteReplies)

  mockReplyPage('Follow-up reply', ['node', 'comments', 'nodes', 0, 'author'])
  await expect(getPRComments('/repo', 3)).rejects.toMatchObject(incompleteReplies)
})
