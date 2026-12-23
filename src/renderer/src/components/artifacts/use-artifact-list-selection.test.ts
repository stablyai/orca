// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useArtifactListSelection } from './use-artifact-list-selection'

const FILTERED = ['a', 'c']
const ALL = ['a', 'b', 'c', 'd']

// Select all clears the range anchor; a later shift-click must not widen the bulk-delete batch to unchecked rows.
it('keeps the range anchor cleared after selecting all filtered artifacts', () => {
  const { result, rerender } = renderHook(
    ({ slugs }: { slugs: readonly string[] }) => useArtifactListSelection(slugs),
    { initialProps: { slugs: FILTERED } }
  )
  act(() => result.current.toggleAllVisible())
  rerender({ slugs: ALL })
  act(() => result.current.toggle('d', true))
  expect(result.current.checkedSlugs).toEqual(new Set(['a', 'c', 'd']))
})
