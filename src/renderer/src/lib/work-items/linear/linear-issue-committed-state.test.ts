// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { LinearReadScope } from '@/store/slices/linear/linear-slice-scope'
import { useLinearIssueListResult } from './linear-issue-committed-state'

const scope: LinearReadScope = {
  settings: { kind: 'local' },
  contextKey: 'local',
  runtimeContextKey: 'local',
  cachePrefix: null,
  explicitSource: true,
  isCurrentRuntime: () => true
}

it('retains rows for a growing collection without accepting publications from the previous target', () => {
  const { result, rerender } = renderHook(
    ({ collection, limit }) => useLinearIssueListResult<string[]>(collection, limit, [], scope),
    { initialProps: { collection: 'workspace-a', limit: 108 } }
  )

  act(() => {
    result.current.setData(['A-108'])
    result.current.setHasMore(true)
  })
  const publishPreviousRows = result.current.setData

  rerender({ collection: 'workspace-a', limit: 144 })
  expect(result.current).toMatchObject({ data: ['A-108'], hasMore: true, loading: true })
  act(() => publishPreviousRows(['stale']))
  expect(result.current.data).toEqual(['A-108'])

  rerender({ collection: 'workspace-b', limit: 216 })
  expect(result.current).toMatchObject({ data: [], hasMore: false, loading: false })
})
