// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { migrateWorktreeIdentityWithOpenEditors } from '@/lib/editor/file-operations/move-open-editors-with-workspace'
import { useAppStore } from '@/store/index'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { FileContent } from './editor-panel-content-types'
import { useEditorPanelContentState } from './useEditorPanelContentState'

const readFile = vi.hoisted(() => vi.fn())
vi.mock('./editor-panel-file-reads', () => ({ readEditorPanelFileContent: readFile }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const OLD = 'repo::/old'
const NEW = 'repo::/new'
const text: FileContent = { content: 'on disk', isBinary: false }
let main: TabsDrawnFromMain

const listProjectAt = (path: string): void =>
  useAppStore.setState({
    repos: [
      {
        id: 'repo',
        path,
        kind: 'folder',
        displayName: 'p',
        badgeColor: '',
        addedAt: 1,
        executionHostId: 'local'
      }
    ],
    worktreesByRepo: {
      repo: [makeWorktree({ id: `repo::${path}`, repoId: 'repo', path, hostId: 'local' })]
    }
  })

beforeEach(async () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  main = await drawTabsFromMain(useAppStore)
  listProjectAt('/old')
})
afterEach(() => {
  main.close()
  readFile.mockReset()
})

it('shows a dirty file whose project is listed at its new folder while the read is pending', async () => {
  useAppStore.getState().openFile({
    filePath: '/old/draft.txt',
    relativePath: 'draft.txt',
    worktreeId: OLD,
    language: 'plaintext',
    mode: 'edit'
  })
  const { id } = useAppStore.getState().openFiles[0]!
  useAppStore.getState().setEditorDraft(id, 'draft')
  useAppStore.getState().markFileDirty(id, true)
  await main.settle()
  readFile.mockResolvedValue(text)
  const { result, unmount } = renderHook(() => {
    const openFiles = useAppStore((state) => state.openFiles)
    return useEditorPanelContentState({
      activeFile: openFiles[0] ?? null,
      isChangesMode: false,
      openFiles,
      gitStatusEntries: undefined,
      editorViewMode: {}
    })
  })
  await vi.waitFor(() => expect(Object.values(result.current.fileContents)).toEqual([text]))

  const pending: ((content: FileContent) => void)[] = []
  readFile.mockImplementation(() => new Promise((resolve) => pending.push(resolve)))
  act(() =>
    migrateWorktreeIdentityWithOpenEditors({ oldWorktreeId: OLD, newWorktreeId: NEW }, 'local')
  )
  const moved = useAppStore.getState().openFiles[0]!
  expect(moved).toMatchObject({ worktreeId: NEW, filePath: '/new/draft.txt', isDirty: true })
  await vi.waitFor(() => expect(pending).toHaveLength(1))
  act(() => listProjectAt('/new'))
  readFile.mockResolvedValue(text)
  await act(async () => pending[0]!(text))

  await vi.waitFor(() => expect(result.current.fileContents[moved.id]).toEqual(text))
  expect(useAppStore.getState().editorDrafts[moved.id]).toBe('draft')
  unmount()
})
