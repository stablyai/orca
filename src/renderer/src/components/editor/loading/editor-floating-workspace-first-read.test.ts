// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import type { FileContent } from './editor-panel-content-types'
import { useEditorPanelFileContentLoader } from './useEditorPanelFileContentLoader'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type * as FileReads from './editor-panel-file-reads'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'

const readFile = vi.hoisted(() => vi.fn())
vi.mock('./editor-panel-file-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof FileReads>()),
  readEditorPanelFileContent: readFile
}))

const floatingDir = '/Users/me/floating'
const filePath = `${floatingDir}/notes.md`
const floatingFile: OpenFile = {
  id: 'floating-tab',
  filePath,
  relativePath: 'notes.md',
  worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
  language: 'markdown',
  isDirty: false,
  mode: 'edit'
}

describe('first read of a floating-workspace file', () => {
  let contents: Record<string, FileContent>
  let load: () => Promise<void>
  let initialState: ReturnType<typeof useAppStore.getState>

  beforeEach(() => {
    initialState = useAppStore.getState()
    useAppStore.setState({ floatingWorkspacePath: null, openFiles: [floatingFile] })
    contents = {}
    const { result } = renderHook(() =>
      useEditorPanelFileContentLoader({
        fileLoadRetryAttemptsRef: { current: {} },
        fileReadGenerationCounterRef: { current: 0 },
        fileReadGenerationRef: { current: {} },
        openFilesRef: { current: [floatingFile] },
        outstandingFileReadsRef: { current: {} },
        setFileContents: (update) => {
          contents = typeof update === 'function' ? update(contents) : update
        }
      })
    )
    load = () =>
      result.current(filePath, floatingFile.id, FLOATING_TERMINAL_WORKTREE_ID, 'notes.md')
  })

  afterEach(() => {
    readFile.mockReset()
    useAppStore.setState(initialState, true)
  })

  it('stores the content when the workspace folder resolves while the read is pending', async () => {
    let finishRead: (content: FileContent) => void = () => {}
    readFile.mockImplementation(
      () =>
        new Promise<FileContent>((resolve) => {
          finishRead = resolve
        })
    )
    const loading = load()
    useAppStore.getState().setFloatingWorkspacePath(floatingDir)
    await vi.waitFor(() => expect(readFile).toHaveBeenCalledTimes(1))
    finishRead({ content: '# notes', isBinary: false })
    await loading

    expect(contents[floatingFile.id]).toEqual({ content: '# notes', isBinary: false })
  })
})
