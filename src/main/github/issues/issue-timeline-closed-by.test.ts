import { beforeEach, expect, it, vi } from 'vitest'

const { ghExecFileAsyncMock } = vi.hoisted(() => ({ ghExecFileAsyncMock: vi.fn() }))

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: ghExecFileAsyncMock
}))

import { getIssueDetailsViaGraphQL } from './issue-work-item-details'

// What REST returns for an issue closed by a merged PR: no closer, and a null reason.
const restClosed = {
  node_id: 'CE_1',
  event: 'closed',
  actor: { login: 'maintainer' },
  commit_id: null,
  state_reason: null,
  created_at: '2026-12-22T23:50:24Z'
}

const closingPR = {
  number: 12,
  title: 'Fix it',
  url: 'https://github.com/acme/app/pull/12'
}

function respond(closer: typeof closingPR | null, errors?: unknown[]) {
  const issue = {
    body: 'Body',
    comments: { pageInfo: { hasNextPage: false }, nodes: [] },
    timelineItems: { nodes: [{ id: 'CE_1', stateReason: 'COMPLETED', closer }] }
  }
  const stdout = JSON.stringify({ data: { repository: { issue } }, errors })
  ghExecFileAsyncMock.mockImplementation(async (args: string[]) => {
    if (!args.includes('graphql')) {
      return { stdout: JSON.stringify(restClosed), stderr: '' }
    }
    if (errors) {
      throw Object.assign(new Error('gh: Resource not accessible'), { stdout })
    }
    return { stdout, stderr: '' }
  })
}

const readDetails = () =>
  getIssueDetailsViaGraphQL('/repo', 7, { owner: 'acme', repo: 'app', host: 'github.com' })

beforeEach(() => {
  ghExecFileAsyncMock.mockReset()
})

it('names the pull request that closed the issue', async () => {
  respond(closingPR)

  expect((await readDetails())?.timelineItems).toMatchObject([
    {
      event: 'closed',
      actor: 'maintainer',
      stateReason: 'completed',
      closer: { type: 'pr', number: 12, title: 'Fix it', url: closingPR.url }
    }
  ])
})

it('keeps the issue details when the closing pull request is not readable', async () => {
  respond(null, [
    {
      type: 'FORBIDDEN',
      path: ['repository', 'issue', 'timelineItems', 'nodes', 0, 'closer'],
      message: 'Resource not accessible by personal access token'
    }
  ])

  const details = await readDetails()

  expect(details?.body).toBe('Body')
  expect(details?.timelineItems).toMatchObject([{ event: 'closed', stateReason: 'completed' }])
  expect(details?.timelineItems[0]?.closer).toBeUndefined()
})
