// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import {
  getRuntimeGitBranchDiff,
  getRuntimeGitDiff
} from '@/runtime/source-control/git/runtime-git-diff-client'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { useEditorPanelDiffContentLoader } from './useEditorPanelDiffContentLoader'

vi.mock('@/runtime/source-control/git/runtime-git-diff-client', () => ({
  getRuntimeGitBranchDiff: vi.fn(),
  getRuntimeGitCommitDiff: vi.fn(),
  getRuntimeGitDiff: vi.fn()
}))
vi.mock('@/lib/editor/file-operations/editor-file-operation-owner', () => ({
  getEditorFileReadContext: () => ({ target: { kind: 'local' } })
}))

const diff = {
  kind: 'text' as const,
  originalContent: 'old',
  modifiedContent: 'new',
  originalIsBinary: false as const,
  modifiedIsBinary: false as const
}

function renderLoader() {
  return renderHook(() =>
    useEditorPanelDiffContentLoader({
      diffReadGenerationCounterRef: { current: 0 },
      diffReadGenerationRef: { current: {} },
      outstandingDiffReadsRef: { current: {} },
      setDiffContents: () => {}
    })
  ).result
}

it('TC-014-1 a nested repository staged rename sends the repository-relative old path', async () => {
  vi.mocked(getRuntimeGitDiff).mockResolvedValueOnce(diff)
  const file = makeOpenFile({
    id: 'diff-tab',
    worktreeId: 'wt-1',
    filePath: '/repo/pkg/sub/src/a.ts',
    relativePath: 'pkg/sub/src/a.ts',
    repoPath: 'pkg/sub',
    branchOldPath: 'pkg/sub/src/old.ts',
    mode: 'diff',
    diffSource: 'staged'
  })

  await renderLoader().current(file)

  // Both paths name the repository, as the diff read runs inside `repoPath`.
  expect(getRuntimeGitDiff).toHaveBeenCalledWith(
    expect.anything(),
    {
      filePath: 'src/a.ts',
      staged: true,
      compareAgainstHead: false,
      oldPath: 'src/old.ts',
      repoPath: 'pkg/sub'
    },
    expect.anything()
  )
})

it('TC-014-2 a branch diff keeps the workspace-relative old path it is read against', async () => {
  vi.mocked(getRuntimeGitBranchDiff).mockResolvedValueOnce(diff)
  const file = makeOpenFile({
    id: 'diff-tab',
    worktreeId: 'wt-1',
    filePath: '/repo/pkg/sub/src/a.ts',
    relativePath: 'pkg/sub/src/a.ts',
    repoPath: 'pkg/sub',
    branchOldPath: 'pkg/sub/src/old.ts',
    mode: 'diff',
    diffSource: 'branch',
    branchCompare: {
      baseRef: 'main',
      baseOid: '1'.repeat(40),
      compareRef: 'main',
      headOid: '2'.repeat(40),
      mergeBase: '3'.repeat(40),
      compareVersion: 'v1'
    }
  })

  await renderLoader().current(file)

  // The branch diff runs in the workspace root, so both paths stay workspace-relative.
  expect(getRuntimeGitBranchDiff).toHaveBeenCalledWith(
    expect.anything(),
    {
      compare: {
        baseRef: 'main',
        baseOid: '1'.repeat(40),
        headOid: '2'.repeat(40),
        mergeBase: '3'.repeat(40)
      },
      filePath: 'pkg/sub/src/a.ts',
      oldPath: 'pkg/sub/src/old.ts'
    },
    expect.anything()
  )
})
