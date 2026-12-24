import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { getPRDetailContext, withStandingReviewVerdicts } from './pull-request-detail-context'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({ ghExecFileAsync: vi.fn() }))

const repository = { owner: 'acme', repo: 'project', host: 'github.com' }
const comment = (login: string) => ({ login, state: 'COMMENTED', avatarUrl: null })
const item = {
  latestReviews: [comment('approver'), comment('blocker'), comment('dismissed'), comment('other')]
}

function readContext(latestOpinionatedReviews: unknown, errors?: unknown[]) {
  const pullRequest = {
    viewerDidAuthor: false,
    body: 'Body',
    headRefOid: 'head',
    baseRefOid: 'base',
    participants: { nodes: [{ login: 'approver', avatarUrl: '' }] },
    latestOpinionatedReviews
  }
  const viewedPullRequest = {
    id: 'PR_7',
    files: {
      pageInfo: { hasNextPage: false },
      nodes: [{ path: 'src/a.ts', viewerViewedState: 'VIEWED' }]
    }
  }
  const data = { repository: { pullRequest, viewedPullRequest } }
  vi.mocked(ghExecFileAsync).mockResolvedValueOnce({
    stdout: JSON.stringify({ data, errors }),
    stderr: ''
  })
  return getPRDetailContext('/repo', 7, repository)
}

it('restores the standing verdict of a reviewer who commented afterwards', async () => {
  const { standingVerdicts } = await readContext({
    nodes: [
      { state: 'APPROVED', author: { login: 'approver' } },
      { state: 'CHANGES_REQUESTED', author: { login: 'blocker' } },
      { state: 'DISMISSED', author: { login: 'dismissed' } },
      { state: 'APPROVED', author: null },
      null
    ]
  })

  expect(withStandingReviewVerdicts(item, standingVerdicts).latestReviews).toEqual([
    { login: 'approver', state: 'APPROVED', avatarUrl: null },
    { login: 'blocker', state: 'CHANGES_REQUESTED', avatarUrl: null },
    comment('dismissed'),
    comment('other')
  ])
})

it('loses only the verdicts when GitHub cannot return them', async () => {
  const context = await readContext(null, [
    { path: ['repository', 'pullRequest', 'latestOpinionatedReviews'] }
  ])

  expect(withStandingReviewVerdicts(item, context.standingVerdicts)).toEqual(item)
  expect(context).toMatchObject({
    participants: [{ login: 'approver' }],
    metadata: { body: 'Body', headSha: 'head', baseSha: 'base' },
    viewedStates: { pullRequestId: 'PR_7', viewedStates: new Map([['src/a.ts', 'VIEWED']]) }
  })
})

it("counts only the viewer's own standing approval", async () => {
  const viewerApprovedAfter = async (state: string) => {
    const { viewerReview } = await readContext({
      nodes: [
        { state: 'APPROVED', viewerDidAuthor: false, author: { login: 'approver' } },
        { state, viewerDidAuthor: true, author: { login: 'viewer' } }
      ]
    })
    return viewerReview?.approved
  }

  expect(await viewerApprovedAfter('APPROVED')).toBe(true)
  expect(await viewerApprovedAfter('DISMISSED')).toBe(false)
})
