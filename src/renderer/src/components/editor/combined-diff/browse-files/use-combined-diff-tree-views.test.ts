// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { GitBranchChangeEntry } from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import {
  buildCombinedDiffBranchTreeRoots,
  buildCombinedDiffUncommittedTreeGroups
} from './combined-diff-file-tree-model'
import { useCombinedDiffTreeViews } from './use-combined-diff-tree-views'

const PACKAGES = 30
const FILES_PER_PACKAGE = 100

function branchPath(pkg: number, file: number): string {
  return `pkg-${String(pkg).padStart(2, '0')}/src/file-${String(file).padStart(3, '0')}.ts`
}

// 30 packages x 100 files; each `pkg-NN/src` compacts into one directory row.
const branchEntries: GitBranchChangeEntry[] = Array.from({ length: PACKAGES }, (_, pkg) =>
  Array.from({ length: FILES_PER_PACKAGE }, (_, file) => ({
    path: branchPath(pkg, file),
    status: 'modified' as const
  }))
).flat()
const branchRoots = buildCombinedDiffBranchTreeRoots('branch', branchEntries)

function branchViewedKeys(packages: number): Set<string> {
  return new Set(
    branchEntries
      .slice(0, packages * FILES_PER_PACKAGE)
      .map((entry) => `combined-branch:${entry.path}`)
  )
}

type HookProps = Parameters<typeof useCombinedDiffTreeViews>[0]

function renderTreeViews(initial: Partial<HookProps> = {}) {
  let props: HookProps = {
    uncommittedTreeGroups: [],
    branchTreeRoots: branchRoots,
    collapsedDirectoryKeys: new Set<string>(),
    includeViewed: true,
    mode: 'branch',
    viewedSectionKeys: new Set<string>(),
    ...initial
  }
  const hook = renderHook((current: HookProps) => useCombinedDiffTreeViews(current), {
    initialProps: props
  })
  return {
    result: hook.result,
    update: (next: Partial<HookProps>) => {
      props = { ...props, ...next }
      hook.rerender(props)
    }
  }
}

describe('useCombinedDiffTreeViews', () => {
  it('keeps include-viewed rows across viewed-set changes on a large tree', () => {
    const { result, update } = renderTreeViews()
    const initialView = result.current.branchView
    expect(initialView.rows).toHaveLength(3030)
    expect(initialView.rows[0]?.name).toBe('pkg-00/src')
    expect(initialView.rows[1]?.path).toBe('pkg-00/src/file-000.ts')
    expect(initialView.rows.at(-1)?.path).toBe('pkg-29/src/file-099.ts')

    // Each section load settlement or viewed toggle hands the tree a new viewed set.
    for (let loaded = 1; loaded <= PACKAGES; loaded += 1) {
      update({ viewedSectionKeys: branchViewedKeys(loaded) })
      expect(result.current.branchView).toBe(initialView)
    }
  })

  it('re-flattens include-viewed rows when the directory fold changes', () => {
    const { result, update } = renderTreeViews()
    const initialRows = result.current.branchView.rows
    update({ collapsedDirectoryKeys: new Set(['dir::combined-branch::pkg-00/src']) })
    expect(result.current.branchView.rows).not.toBe(initialRows)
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

  it('applies the same rules to uncommitted area groups', () => {
    const entries: GitStatusEntry[] = [
      { path: 'src/a.ts', status: 'modified', area: 'unstaged' },
      { path: 'src/b.ts', status: 'modified', area: 'unstaged' },
      { path: 'docs/c.md', status: 'added', area: 'staged' }
    ]
    const groups = buildCombinedDiffUncommittedTreeGroups(entries)
    const { result, update } = renderTreeViews({
      uncommittedTreeGroups: groups,
      branchTreeRoots: [],
      mode: 'uncommitted'
    })
    const unstaged = result.current.uncommittedViewsByArea.get('unstaged')
    expect(unstaged?.rows.map((row) => row.path)).toEqual(['src', 'src/a.ts', 'src/b.ts'])

    update({ viewedSectionKeys: new Set(['unstaged:src/a.ts']) })
    expect(result.current.uncommittedViewsByArea.get('unstaged')).toBe(unstaged)

    update({ includeViewed: false })
    expect(
      result.current.uncommittedViewsByArea.get('unstaged')?.rows.map((row) => row.path)
    ).toEqual(['src', 'src/b.ts'])
    expect(result.current.uncommittedViewsByArea.get('staged')?.count).toBe(1)
  })
})
