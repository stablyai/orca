import { expect, it, vi } from 'vitest'
import { ProjectViewTable } from '../../../shared/rpc-contract/github/github-project-params'
import { getProjectViewTable } from './project-view-table'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: async (args: string[]) => {
    const view = { id: 'view', layout: 'TABLE_LAYOUT', filter: 'is:open' }
    const issues = [
      { id: 'a', type: 'ISSUE', content: { state: 'OPEN' } },
      { id: 'b', type: 'ISSUE', content: { state: 'CLOSED' } }
    ]
    const query = args.find((arg) => arg.startsWith('q='))
    const nodes = issues.filter(
      (issue) => query === 'q=' || query === `q=is:${issue.content.state.toLowerCase()}`
    )
    const totalCount = query === 'q=status:Todo' ? 501 : nodes.length
    const projectV2 = query
      ? { items: { nodes, totalCount, pageInfo: { hasNextPage: false } } }
      : { id: 'project', views: { nodes: [view] } }
    return { stdout: JSON.stringify({ data: { organization: { projectV2 } } }), stderr: '' }
  }
}))

it('keeps saved, cleared and replaced project filters distinct across RPC', async () => {
  const request = { owner: 'acme', ownerType: 'organization', projectNumber: 1, viewId: 'view' }
  const read = (override: { queryOverride?: string }) =>
    getProjectViewTable(ProjectViewTable.parse({ ...request, ...override }))

  expect(await read({})).toMatchObject({ ok: true, data: { rows: [{ id: 'a' }] } })
  expect(await read({ queryOverride: '' })).toMatchObject({
    ok: true,
    data: {
      selectedView: { filter: 'is:open' },
      viewFilterCleared: true,
      rows: [{ id: 'a' }, { id: 'b' }]
    }
  })
  expect(await read({ queryOverride: 'is:closed' })).toMatchObject({
    ok: true,
    data: { rows: [{ id: 'b' }] }
  })
  expect(await read({ queryOverride: 'status:Todo' })).toMatchObject({
    ok: false,
    error: { type: 'too_large' },
    totalCount: 501,
    viewFilter: 'is:open'
  })
})
