import { expect, it, vi } from 'vitest'

const { ghExecFileAsyncMock } = vi.hoisted(() => ({ ghExecFileAsyncMock: vi.fn() }))

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: ghExecFileAsyncMock
}))

import { getIssueTimelineItems } from './issue-timeline'

it('does not report the person who was mentioned as the one who mentioned the issue', async () => {
  // Shape GitHub returns after maintainer comments "@reporter ...": the mention's actor is reporter.
  const events = [
    {
      id: 1,
      node_id: 'IC_1',
      event: 'commented',
      actor: { login: 'maintainer' },
      created_at: '2026-12-22T14:09:51Z',
      body: '@reporter which version is this?'
    },
    {
      id: 2,
      node_id: 'MEE_2',
      event: 'mentioned',
      actor: { login: 'reporter' },
      commit_id: null,
      created_at: '2026-12-22T14:09:53Z'
    },
    {
      event: 'cross-referenced',
      actor: { login: 'contributor' },
      created_at: '2026-12-22T15:00:00Z',
      source: {
        type: 'issue',
        issue: {
          number: 12,
          title: 'Fix it',
          html_url: 'https://github.com/acme/app/pull/12',
          repository: { name: 'app', owner: { login: 'acme' } },
          pull_request: {}
        }
      }
    }
  ]
  ghExecFileAsyncMock.mockResolvedValue({
    stdout: events.map((event) => JSON.stringify(event)).join('\n'),
    stderr: ''
  })

  const items = await getIssueTimelineItems({ owner: 'acme', repo: 'app' }, 7, {})

  expect(items.map(({ event, actor, source }) => [event, actor, source?.number])).toEqual([
    ['cross-referenced', 'contributor', 12]
  ])
})
