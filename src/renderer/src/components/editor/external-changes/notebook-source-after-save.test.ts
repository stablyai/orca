// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { MAX_NOTEBOOK_SOURCE_VIEW_CHARS } from '../../../../../shared/editor/notebooks/notebook-file-size-limit'
import { ORCA_EDITOR_FILE_SAVED_EVENT } from '../autosave/editor-autosave'
import type { FileContent } from '../loading/editor-panel-content-types'
import { admitNotebookRead } from '../loading/notebook-read-admission'
import { getEditorPanelRenderModel } from '../panel/editor-panel-render-model'
import { useEditorPanelExternalContentEvents } from './useEditorPanelExternalContentEvents'

const tab: OpenFile = {
  id: '/repo/train.ipynb',
  filePath: '/repo/train.ipynb',
  relativePath: 'train.ipynb',
  worktreeId: 'wt',
  language: 'notebook',
  mode: 'edit',
  isDirty: false
}
// Past the Source limit and not valid JSON: only Source can repair it.
const grownDraft = `{"cells": [${' '.repeat(MAX_NOTEBOOK_SOURCE_VIEW_CHARS)}`

afterEach(() => {
  cleanup()
  useAppStore.setState({ markdownViewMode: {} })
})

function renderModel(fileContents: Record<string, FileContent>) {
  return getEditorPanelRenderModel({
    activeFile: tab,
    fileContents,
    editorDrafts: {},
    gitStatusEntries: undefined,
    gitBranchEntries: undefined,
    markdownViewMode: useAppStore.getState().markdownViewMode,
    markdownRichModeSizeOverridden: false,
    isChangesMode: false,
    canOpenWorkspaceFileBrowser: true
  })
}

it('keeps a Source tab in Source after saving a draft grown past the limit', () => {
  useAppStore.getState().setMarkdownViewMode(tab.id, 'source')
  const { result } = renderHook(() => {
    const [fileContents, setFileContents] = useState<Record<string, FileContent>>({
      [tab.id]: { content: '{"cells":[]}', isBinary: false }
    })
    useEditorPanelExternalContentEvents({
      activeContentFileIdRef: { current: tab.id },
      invalidateContent: () => {},
      invalidateDiffContent: () => {},
      isVisibleRef: { current: true },
      loadDiffContent: async () => {},
      loadFileContent: async () => {},
      openFilesRef: { current: [tab] },
      editorViewModeRef: { current: {} },
      setFileContents,
      setDiffContents: () => {}
    })
    return fileContents
  })

  // The save rebaselines the tab on the saved text.
  act(() => {
    window.dispatchEvent(
      new CustomEvent(ORCA_EDITOR_FILE_SAVED_EVENT, {
        detail: { fileId: tab.id, content: grownDraft }
      })
    )
  })
  expect(result.current[tab.id]?.content === grownDraft).toBe(true)
  const saved = renderModel(result.current)
  expect(saved.mdViewMode).toBe('source')
  expect(saved.availableEditorToggleModes).toContain('source')

  // A reload keeps that view; opening the file again starts in the notebook view, without Source.
  admitNotebookRead(tab.filePath, tab.id, { content: grownDraft }, false, true)
  expect(renderModel(result.current).mdViewMode).toBe('source')
  admitNotebookRead(tab.filePath, tab.id, { content: grownDraft }, false, false)
  const reopened = renderModel(result.current)
  expect(reopened.mdViewMode).toBe('rich')
  expect(reopened.availableEditorToggleModes).not.toContain('source')
})
