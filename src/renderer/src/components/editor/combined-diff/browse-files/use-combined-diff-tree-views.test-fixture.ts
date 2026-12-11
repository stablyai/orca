import { renderHook } from '@testing-library/react'
import type { GitBranchChangeEntry } from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import {
  buildCombinedDiffBranchTreeRoots,
  buildCombinedDiffUncommittedTreeGroups
} from './combined-diff-file-tree-model'
import { useCombinedDiffTreeViews } from './use-combined-diff-tree-views'

export const PACKAGES = 30
const FILES_PER_PACKAGE = 100

export function branchPath(pkg: number, file: number): string {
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

export const uncommittedGroups = buildCombinedDiffUncommittedTreeGroups([
  { path: 'src/a.ts', status: 'modified', area: 'unstaged' },
  { path: 'src/b.ts', status: 'modified', area: 'unstaged' },
  { path: 'docs/c.md', status: 'added', area: 'staged' }
] satisfies GitStatusEntry[])

/** Section keys of the first `packages` packages, as the viewer reports viewed sections. */
export function branchViewedKeys(packages: number): Set<string> {
  return new Set(
    branchEntries
      .slice(0, packages * FILES_PER_PACKAGE)
      .map((entry) => `combined-branch:${entry.path}`)
  )
}

type HookProps = Parameters<typeof useCombinedDiffTreeViews>[0]

export function renderTreeViews(initial: Partial<HookProps> = {}) {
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
