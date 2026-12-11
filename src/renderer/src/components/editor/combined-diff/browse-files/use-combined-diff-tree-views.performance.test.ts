// @vitest-environment happy-dom
// Guards #57991: with viewed files included, viewed-set changes must not re-flatten the tree.
import { describe, expect, it } from 'vitest'
import {
  branchViewedKeys,
  PACKAGES,
  renderTreeViews,
  uncommittedGroups
} from './use-combined-diff-tree-views.test-fixture'

describe('useCombinedDiffTreeViews perf contract', () => {
  it('reuses included branch rows across every section-load viewed change', () => {
    const { result, update } = renderTreeViews()
    const initialView = result.current.branchView
    for (let loaded = 1; loaded <= PACKAGES; loaded += 1) {
      update({ viewedSectionKeys: branchViewedKeys(loaded) })
      expect(result.current.branchView).toBe(initialView)
    }
  })

  it('reuses included uncommitted rows across viewed changes', () => {
    const { result, update } = renderTreeViews({
      uncommittedTreeGroups: uncommittedGroups,
      branchTreeRoots: [],
      mode: 'uncommitted'
    })
    const unstaged = result.current.uncommittedViewsByArea.get('unstaged')
    update({ viewedSectionKeys: new Set(['unstaged:src/a.ts']) })
    expect(result.current.uncommittedViewsByArea.get('unstaged')).toBe(unstaged)
  })
})
