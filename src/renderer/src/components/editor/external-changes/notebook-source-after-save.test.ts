// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { MAX_NOTEBOOK_SOURCE_VIEW_CHARS } from '../../../../../shared/editor/notebooks/notebook-file-size-limit'
import {
  ORCA_EDITOR_FILE_SAVED_EVENT,
  notifyEditorFileCacheStale
} from '../autosave/editor-autosave'
import type { FileContent } from '../loading/editor-panel-content-types'
import { withLoadedFileContent } from '../loading/loaded-file-content'
import { verifyNotebookSourceSession } from '../notebook/notebook-source-session'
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

beforeEach(() => {
  useAppStore.setState({ openFiles: [tab] })
})
afterEach(() => {
  cleanup()
  useAppStore.setState({ openFiles: [], markdownViewMode: {}, notebookSourceSessions: {} })
})

const session = () => useAppStore.getState().notebookSourceSessions[tab.id]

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
    const fileContentsRef = useRef(fileContents)
    fileContentsRef.current = fileContents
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
      fileContentsRef,
      setFileContents,
      setDiffContents: () => {}
    })
    return { fileContents, setFileContents }
  })
  return { rendered, loads }
}

/** A read of `content` for the tab, admitted the way the loader admits it. */
async function reload(
  rendered: ReturnType<typeof renderPanel>['rendered'],
  content: string
): Promise<void> {
  const verified = await verifyNotebookSourceSession(tab.id, tab.filePath, content)
  act(() => {
    rendered.result.current.setFileContents((prev) =>
      withLoadedFileContent(prev, tab.id, { content, isBinary: false }, verified)
    )
  })
}

function save(content: string): void {
  act(() => {
    window.dispatchEvent(
      new CustomEvent(ORCA_EDITOR_FILE_SAVED_EVENT, { detail: { fileId: tab.id, content } })
    )
  })
}

it('keeps a Source tab in Source through the save that rebaselines its grown draft', async () => {
  useAppStore.getState().setMarkdownViewMode(tab.id, 'source')
  const { rendered } = renderPanel('{"cells":[]}')
  save(grownDraft)
  expect(rendered.result.current.fileContents[tab.id]?.content === grownDraft).toBe(true)
  expect(viewOf(rendered.result.current.fileContents)).toBe('source')
  // The store keeps only the saved text's identity, never the text.
  await waitFor(() => expect(session()).toBeDefined())
  expect(Object.keys(session() ?? {}).sort()).toEqual(['filePath', 'sha256', 'utf8Bytes'])
  expect(session()?.utf8Bytes).toBe(grownDraft.length)

  // A hidden tab revalidating reads the same text back: the session holds.
  await reload(rendered, `${grownDraft}`)
  expect(viewOf(rendered.result.current.fileContents)).toBe('source')

  // A forced refresh, retry or reopen that reads different text ends it.
  await reload(rendered, `${grownDraft} `)
  expect(viewOf(rendered.result.current.fileContents)).toBe('rich')
  expect(session()).toBeUndefined()
})

it('starts no Source session for a save made outside Source', async () => {
  useAppStore.getState().setMarkdownViewMode(tab.id, 'rich')
  const { rendered } = renderPanel('{"cells":[]}')
  save(grownDraft)
  useAppStore.getState().setMarkdownViewMode(tab.id, 'source')
  expect(viewOf(rendered.result.current.fileContents)).toBe('rich')
  await reload(rendered, grownDraft)
  expect(session()).toBeUndefined()
  expect(viewOf(rendered.result.current.fileContents)).toBe('rich')
})

it('ends the session when another view of the file saves different text', async () => {
  useAppStore.getState().setMarkdownViewMode(tab.id, 'source')
  const { rendered, loads } = renderPanel('{"cells":[]}')
  save(grownDraft)
  await waitFor(() => expect(session()).toBeDefined())
  act(() => notifyEditorFileCacheStale(tab.id, grownDraft))
  expect(viewOf(rendered.result.current.fileContents)).toBe('source')
  // Checking the sibling's text is asynchronous; the session must still be there afterwards.
  await reload(rendered, grownDraft)
  expect(session()).toBeDefined()
  act(() => notifyEditorFileCacheStale(tab.id, `${grownDraft} `))
  await waitFor(() => expect(session()).toBeUndefined())
  await reload(rendered, `${grownDraft} `)
  expect(viewOf(rendered.result.current.fileContents)).toBe('rich')
  // A hidden tab loads lazily on reveal rather than now.
  expect(loads).toEqual([])
})
