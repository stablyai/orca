// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { buildCombinedDiffSections } from '../remember-view/build-combined-diff-sections'
import { useCombinedDiffSectionRowKeys } from '../resolve-changes/use-combined-diff-section-row-keys'
import { useCombinedDiffStaleBaselineRefresh } from './use-combined-diff-stale-baseline-refresh'

// #69021 revisited every sibling as each section loaded.
it('checks only changed rows for stale baselines', () => {
  const sections = buildCombinedDiffSections({
    entries: ['a.ts', 'b.ts'].map((path) => ({
      path,
      status: 'modified' as const,
      area: 'unstaged' as const
    })),
    previousSections: [],
    treeMode: 'uncommitted'
  })
  let reads = 0
  const sibling = {
    ...sections[0]!,
    get baselineStale(): true {
      reads += 1
      return true
    },
    dirty: true
  }
  const requests: number[] = []
  const registry = { requestSectionReloadRef: { current: (index: number) => requests.push(index) } }
  const { rerender } = renderHook(
    (rows) => {
      const { baselineReloads } = useCombinedDiffSectionRowKeys({ sections: rows, generation: 0 })
      const refresh = { sections: rows, registry, baselineReloads }
      useCombinedDiffStaleBaselineRefresh(refresh)
    },
    { initialProps: [sibling, sections[1]!] }
  )
  reads = 0
  rerender([sibling, { ...sections[1]!, loading: false }])
  expect(reads).toBe(0)
  rerender([{ ...sibling, dirty: false }, sections[1]!])
  expect(requests).toEqual([0])
})
