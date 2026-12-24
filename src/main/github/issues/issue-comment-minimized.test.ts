import { beforeEach, expect, it, vi } from 'vitest'

const { ghExecFileAsyncMock } = vi.hoisted(() => ({ ghExecFileAsyncMock: vi.fn() }))

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: ghExecFileAsyncMock
}))

import { getIssueDetailsViaGraphQL } from './issue-work-item-details'

const minimizedComment = {
  databaseId: 1,
  body: 'off topic',
  bodyHTML: '<p>off topic</p>',
  createdAt: '2026-12-23T10:00:00Z',
  url: 'https://github.com/acme/app/issues/7#issuecomment-1',
  isMinimized: true,
  minimizedReason: 'off-topic',
  author: { login: 'someone', avatarUrl: '', __typename: 'User' }
}

const visibleComment = {
  ...minimizedComment,
  databaseId: 2,
  body: 'on topic',
  url: 'https://github.com/acme/app/issues/7#issuecomment-2',
  isMinimized: false,
  minimizedReason: null
}

function respond() {
  const issue = {
    body: 'Body',
    comments: { pageInfo: { hasNextPage: false }, nodes: [minimizedComment, visibleComment] },
    timelineItems: { nodes: [] }
  }
  ghExecFileAsyncMock.mockImplementation(async (args: string[]) => {
    if (!args.includes('graphql')) {
      return { stdout: '[]', stderr: '' }
    }
    return { stdout: JSON.stringify({ data: { repository: { issue } } }), stderr: '' }
  })
}

beforeEach(() => {
  ghExecFileAsyncMock.mockReset()
})

it('keeps why GitHub hides an issue comment', async () => {
  respond()

  const details = await getIssueDetailsViaGraphQL('/repo', 7, {
    owner: 'acme',
    repo: 'app',
    host: 'github.com'
  })

  expect(details?.comments.map((comment) => [comment.id, comment.hiddenReason])).toEqual([
    [1, 'off-topic'],
    [2, undefined]
  ])
})
