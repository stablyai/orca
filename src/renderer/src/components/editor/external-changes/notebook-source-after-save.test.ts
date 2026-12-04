// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { MAX_NOTEBOOK_SOURCE_VIEW_CHARS } from '../../../../../shared/editor/notebooks/notebook-file-size-limit'
import {
  ORCA_EDITOR_FILE_SAVED_EVENT,
  notifyEditorFileCacheStale
} from '../autosave/editor-autosave'
import type { FileContent } from '../loading/editor-panel-content-types'
import { withLoadedFileContent } from '../loading/loaded-file-content'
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

function viewOf(fileContents: Record<string, FileContent>) {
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
  }).mdViewMode
}

function renderPanel(initial: string) {
  const loads: { id: string; force: boolean }[] = []
  const rendered = renderHook(() => {
    const [fileContents, setFileContents] = useState<Record<string, FileContent>>({
      [tab.id]: { content: initial, isBinary: false }
    })
    useEditorPanelExternalContentEvents({
      activeContentFileIdRef: { current: tab.id },
      invalidateContent: () => {},
      invalidateDiffContent: () => {},
      isVisibleRef: { current: false },
      loadDiffContent: async () => {},
      loadFileContent: async (_path, id, _worktree, _relative, options) => {
        loads.push({ id, force: options?.force === true })
      },
      openFilesRef: { current: [tab] },
      editorViewModeRef: { current: {} },
      setFileContents,
      setDiffContents: () => {}
    })
    return { fileContents, setFileContents }
  })
  return { rendered, loads }
}

function save(content: string): void {
  act(() => {
    window.dispatchEvent(
      new CustomEvent(ORCA_EDITOR_FILE_SAVED_EVENT, { detail: { fileId: tab.id, content } })
    )
  })
}

it('keeps a Source tab in Source through the save that rebaselines its grown draft', () => {
  useAppStore.getState().setMarkdownViewMode(tab.id, 'source')
  const { rendered } = renderPanel('{"cells":[]}')
  save(grownDraft)
  expect(rendered.result.current.fileContents[tab.id]?.content === grownDraft).toBe(true)
  expect(viewOf(rendered.result.current.fileContents)).toBe('source')

  // A hidden tab revalidating reads the same text back: the session holds.
  act(() => {
    rendered.result.current.setFileContents((prev) =>
      withLoadedFileContent(prev, tab.id, { content: `${grownDraft}`, isBinary: false })
    )
  })
  expect(viewOf(rendered.result.current.fileContents)).toBe('source')

  // A forced refresh, retry or reopen that reads different text ends it.
  act(() => {
    rendered.result.current.setFileContents((prev) =>
      withLoadedFileContent(prev, tab.id, { content: `${grownDraft} `, isBinary: false })
    )
  })
  expect(viewOf(rendered.result.current.fileContents)).toBe('rich')
})

it('starts no Source session for a save made outside Source', () => {
  useAppStore.getState().setMarkdownViewMode(tab.id, 'rich')
  const { rendered } = renderPanel('{"cells":[]}')
  save(grownDraft)
  useAppStore.getState().setMarkdownViewMode(tab.id, 'source')
  expect(viewOf(rendered.result.current.fileContents)).toBe('rich')
})

it('ends the session when another view of the file saves different text', () => {
  useAppStore.getState().setMarkdownViewMode(tab.id, 'source')
  const { rendered, loads } = renderPanel('{"cells":[]}')
  save(grownDraft)
  act(() => notifyEditorFileCacheStale(tab.id, grownDraft))
  expect(viewOf(rendered.result.current.fileContents)).toBe('source')
  act(() => notifyEditorFileCacheStale(tab.id, `${grownDraft} `))
  expect(viewOf(rendered.result.current.fileContents)).toBe('rich')
  // A hidden tab loads lazily on reveal rather than now.
  expect(loads).toEqual([])
})
