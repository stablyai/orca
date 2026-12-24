import { expect, it, vi } from 'vitest'
import type * as GitLabPaginatedList from '../requests/gitlab-paginated-list'

const mocks = vi.hoisted(() => ({ glab: vi.fn(), pages: vi.fn() }))

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: mocks.glab
}))
vi.mock('../requests/gitlab-paginated-list', async (importOriginal) => ({
  ...(await importOriginal<typeof GitLabPaginatedList>()),
  fetchAllGitLabPages: mocks.pages
}))

import { groupPRComments } from '../../../shared/source-control/review-comments/pr-comment-groups'
import { buildPRCommentsResolutionPrompt } from '../../../shared/source-control/review-comments/pr-comments-resolution-prompt'
import { getWorkItemDetails } from './work-item-details'

const HEAD = 'dc670ef6'
const OLDER_HEAD = '8cf73bfa'

function thread(id: number, head_sha: string, old_line: number | null, new_line: number | null) {
  return {
    id: `thread-${id}`,
    individual_note: false,
    notes: [
      {
        id,
        body: `note ${id}`,
        created_at: `2026-12-01T00:00:0${id}Z`,
        resolvable: true,
        resolved: false,
        position: {
          base_sha: 'base',
          start_sha: 'start',
          head_sha,
          old_path: 'start.go',
          new_path: 'start.go',
          position_type: 'text',
          old_line,
          new_line
        }
      }
    ]
  }
}

it('tells the agent which merge request notes are outdated or on removed lines', async () => {
  mocks.glab.mockResolvedValue({
    stdout: JSON.stringify({ iid: 7, title: 'MR', state: 'opened', sha: HEAD }),
    stderr: ''
  })
  mocks.pages.mockResolvedValue([
    thread(1, HEAD, null, 10),
    thread(2, OLDER_HEAD, null, 288),
    thread(3, HEAD, 42, null),
    thread(4, HEAD, 5, 6)
  ])

  const details = await getWorkItemDetails(
    '/repo',
    7,
    'mr',
    undefined,
    null,
    { host: 'gitlab.com', path: 'group/project' },
    {},
    { includeReviewDetails: false }
  )
  const prompt = buildPRCommentsResolutionPrompt({
    reviewKind: 'MR',
    reviewNumber: 7,
    reviewTitle: 'MR',
    reviewUrl: '',
    groups: groupPRComments(
      (details?.comments ?? []).map(({ reactions: _reactions, ...comment }) => comment)
    )
  })
  const json = prompt.slice(prompt.indexOf('{\n'), prompt.indexOf('\n\nRules:'))
  const groups: { root: { line: number; side: string | null; isOutdated: boolean } }[] =
    JSON.parse(json).selectedCommentGroups

  expect(groups.map(({ root }) => [root.line, root.side, root.isOutdated])).toEqual([
    [10, null, false],
    [288, null, true],
    [42, 'LEFT', false],
    [6, null, false]
  ])
})
