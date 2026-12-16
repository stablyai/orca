// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { OutstandingDiffRead } from './editor-panel-content-types'
import { useEditorPanelDiffContentLoader } from './useEditorPanelDiffContentLoader'

vi.mock('@/lib/editor/file-operations/editor-file-operation-owner', () => ({
  getEditorFileReadContext: () => ({ target: { kind: 'local' } })
}))

const previousWorktreesByRepo = useAppStore.getState().worktreesByRepo

function seedTaskFolder() {
  useAppStore.setState({
    worktreesByRepo: {
      repo: [
        makeWorktree({
          id: 'repo::/task',
          repoId: 'repo',
          path: '/task',
          taskFolderMembers: [
            {
              memberId: 'api',
              displayName: 'api',
              kind: 'git',
              sourcePath: '/parent/api',
              checkoutPath: '/task/api',
              relativePath: 'api'
            }
          ]
        }),
        makeWorktree({ id: 'repo::/plain', repoId: 'repo', path: '/plain' })
      ]
    }
  })
}

const textDiff = {
  kind: 'text',
  originalContent: '',
  modifiedContent: '',
  originalIsBinary: false,
  modifiedIsBinary: false
} as const

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState({ worktreesByRepo: previousWorktreesByRepo })
})

it('diffs a Task Folder tab in its member checkout and other tabs unchanged', async () => {
  seedTaskFolder()
  const diff = vi.fn().mockResolvedValue(textDiff)
  vi.stubGlobal('api', { git: { diff } })
  const outstandingDiffReadsRef: { current: Record<string, OutstandingDiffRead> } = { current: {} }
  const { result } = renderHook(() =>
    useEditorPanelDiffContentLoader({
      diffReadGenerationCounterRef: { current: 0 },
      diffReadGenerationRef: { current: {} },
      outstandingDiffReadsRef,
      setDiffContents: vi.fn()
    })
  )

  await act(() =>
    result.current(
      makeOpenFile({
        id: 'member-tab',
        filePath: '/task/api/src/x.ts',
        relativePath: 'api/src/x.ts',
        worktreeId: 'repo::/task',
        mode: 'diff',
        diffSource: 'unstaged'
      })
    )
  )
  await act(() =>
    result.current(
      makeOpenFile({
        id: 'plain-tab',
        filePath: '/plain/src/x.ts',
        relativePath: 'src/x.ts',
        worktreeId: 'repo::/plain',
        mode: 'diff',
        diffSource: 'unstaged'
      })
    )
  )

  expect(diff).toHaveBeenCalledTimes(2)
  expect(diff.mock.calls[0][0]).toMatchObject({
    worktreePath: '/task/api',
    filePath: 'src/x.ts',
    taskFolderWorktreeId: 'repo::/task'
  })
  expect(diff.mock.calls[1][0]).toMatchObject({ worktreePath: '/plain', filePath: 'src/x.ts' })
  expect(diff.mock.calls[1][0]).not.toHaveProperty('taskFolderWorktreeId')
})

it('reads a turn diff of a Task Folder tab from its member checkout', async () => {
  // Arrange
  seedTaskFolder()
  const commitDiff = vi.fn().mockResolvedValue(textDiff)
  vi.stubGlobal('api', { git: { commitDiff } })
  const { result } = renderHook(() =>
    useEditorPanelDiffContentLoader({
      diffReadGenerationCounterRef: { current: 0 },
      diffReadGenerationRef: { current: {} },
      outstandingDiffReadsRef: { current: {} },
      setDiffContents: vi.fn()
    })
  )
  const beforeOid = 'a'.repeat(40)

  // Act
  await act(() =>
    result.current(
      makeOpenFile({
        id: 'member-turn-tab',
        filePath: '/task/api/src/x.ts',
        relativePath: 'api/src/x.ts',
        worktreeId: 'repo::/task',
        mode: 'diff',
        diffSource: 'turn',
        turnDiff: { beforeOid, afterOid: null }
      })
    )
  )

  // Assert
  expect(commitDiff).toHaveBeenCalledTimes(1)
  expect(commitDiff.mock.calls[0][0]).toMatchObject({
    worktreePath: '/task/api',
    filePath: 'src/x.ts',
    commitOid: null,
    parentOid: beforeOid,
    taskFolderWorktreeId: 'repo::/task'
  })
})
