// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { publishLinearIssuePatch } from '@/store/slices/linear/linear-issue-read-lifecycle'
import type { LinearReadScope } from '@/store/slices/linear/linear-slice-scope'
import type { LinearIssue } from '../../../../../shared/linear/issue-types'
import type { LinearCollectionResult } from '../../../../../shared/linear/workspace-types'
import { useLinearIssueListResult } from './linear-issue-committed-state'

const scope: LinearReadScope = {
  settings: { kind: 'local' },
  contextKey: 'local',
  runtimeContextKey: 'local',
  cachePrefix: null,
  explicitSource: true,
  isCurrentRuntime: () => true
}

const issue: LinearIssue = {
  id: 'issue-a',
  identifier: 'A-108',
  title: 'Retained issue',
  url: 'https://linear.app/testing/issue/A-108',
  team: { id: 'team-a', name: 'Team A', key: 'A' },
  state: { name: 'Todo', type: 'unstarted', color: '#666666' },
  labels: [],
  labelIds: [],
  priority: 0,
  updatedAt: '2026-01-01T00:00:00Z'
}

it('retains rows for a growing collection without accepting publications from the previous target', () => {
  const { result, rerender } = renderHook(
    ({ collection, limit }) =>
      useLinearIssueListResult<LinearIssue[]>(collection, limit, [], scope),
    { initialProps: { collection: 'workspace-a', limit: 108 } }
  )

  act(() => {
    result.current.setData([issue])
    result.current.setHasMore(true)
  })
  const publishPreviousRows = result.current.setData

  rerender({ collection: 'workspace-a', limit: 144 })
  expect(result.current).toMatchObject({ data: [issue], hasMore: true, loading: true })
  act(() => publishPreviousRows([]))
  expect(result.current.data).toEqual([issue])

  rerender({ collection: 'workspace-b', limit: 216 })
  expect(result.current).toMatchObject({ data: [], hasMore: false, loading: false })
})

it('applies issue patches to rows retained after a failed expansion without changing membership', () => {
  const { result, rerender } = renderHook(
    ({ limit }) =>
      useLinearIssueListResult<LinearCollectionResult<LinearIssue>>(
        'workspace-a',
        limit,
        { items: [] },
        scope
      ),
    { initialProps: { limit: 108 } }
  )
  act(() => result.current.setData({ items: [issue], hasMore: true }))
  rerender({ limit: 144 })
  act(() => {
    result.current.setError('Expansion failed')
    result.current.setLoading(false)
  })

  const done = { name: 'Done', type: 'completed', color: '#006600' }
  act(() => {
    publishLinearIssuePatch({ ...scope, contextKey: 'remote' }, issue.id, { title: 'Other host' })
    publishLinearIssuePatch(scope, 'outside-list', { title: 'Outside this list' })
    publishLinearIssuePatch(scope, issue.id, { state: done })
  })

  expect(result.current.data).toEqual({ items: [{ ...issue, state: done }], hasMore: true })
  expect(result.current.error).toBe('Expansion failed')
})
