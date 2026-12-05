// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  branchPath,
  branchViewedKeys,
  renderTreeViews,
  uncommittedGroups
} from './use-combined-diff-tree-views.test-fixture'

describe('useCombinedDiffTreeViews', () => {
  it('shows every file of a large tree while viewed files are included', () => {
    const { result, update } = renderTreeViews()
    update({ viewedSectionKeys: branchViewedKeys(30) })
    const { rows, count, visibleFileCounts } = result.current.branchView
    expect(rows).toHaveLength(3030)
    expect(rows[0]?.name).toBe('pkg-00/src')
    expect(rows[1]?.path).toBe('pkg-00/src/file-000.ts')
    expect(rows.at(-1)?.path).toBe('pkg-29/src/file-099.ts')
    expect(count).toBe(0)
    expect(visibleFileCounts).toBeUndefined()
  })

  it('re-flattens included rows when the directory fold changes', () => {
    const { result, update } = renderTreeViews()
    update({ collapsedDirectoryKeys: new Set(['dir::combined-branch::pkg-00/src']) })
    expect(result.current.branchView.rows).toHaveLength(2930)
    expect(result.current.branchView.rows[1]?.name).toBe('pkg-01/src')
  })

  it('hides viewed files when filtering and tracks later viewed changes', () => {
    const { result, update } = renderTreeViews({
      includeViewed: false,
      viewedSectionKeys: branchViewedKeys(15)
    })
    expect(result.current.branchView.count).toBe(1500)
    expect(result.current.branchView.rows).toHaveLength(1515)
    expect(result.current.branchView.rows[0]?.name).toBe('pkg-15/src')
    expect(
      result.current.branchView.visibleFileCounts?.get('dir::combined-branch::pkg-15/src')
    ).toBe(100)

    const viewed = branchViewedKeys(15)
    viewed.add(`combined-branch:${branchPath(15, 0)}`)
    update({ viewedSectionKeys: viewed })
    expect(result.current.branchView.count).toBe(1499)
    expect(result.current.branchView.rows[1]?.path).toBe('pkg-15/src/file-001.ts')
    expect(
      result.current.branchView.visibleFileCounts?.get('dir::combined-branch::pkg-15/src')
    ).toBe(99)

    update({ includeViewed: true })
    expect(result.current.branchView.rows).toHaveLength(3030)
    expect(result.current.branchView.visibleFileCounts).toBeUndefined()
  })

  it('filters uncommitted area groups by their own section keys', () => {
    const { result, update } = renderTreeViews({
      uncommittedTreeGroups: uncommittedGroups,
      branchTreeRoots: [],
      mode: 'uncommitted',
      viewedSectionKeys: new Set(['unstaged:src/a.ts'])
    })
    expect(
      result.current.uncommittedViewsByArea.get('unstaged')?.rows.map((row) => row.path)
    ).toEqual(['src', 'src/a.ts', 'src/b.ts'])

    update({ includeViewed: false })
    expect(
      result.current.uncommittedViewsByArea.get('unstaged')?.rows.map((row) => row.path)
    ).toEqual(['src', 'src/b.ts'])
    expect(result.current.uncommittedViewsByArea.get('staged')?.count).toBe(1)
  })
})
