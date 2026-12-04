// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type * as FileOperationOwner from '@/lib/editor/file-operations/editor-file-operation-owner'
import { MAX_NOTEBOOK_SOURCE_VIEW_CHARS } from '../../../../../shared/editor/notebooks/notebook-file-size-limit'
import { ORCA_EDITOR_FILE_SAVED_EVENT } from '../autosave/editor-autosave'
import { useEditorPanelContentState } from '../loading/useEditorPanelContentState'
import { getEditorPanelRenderModel } from '../panel/editor-panel-render-model'
import { TabGroupEditorSlot } from '../../tab-group/TabGroupEditorSlot'

const disk = vi.hoisted(() => ({ content: '' }))
vi.mock('@/runtime/files/reads/runtime-file-read-client', () => ({
  readRuntimeFileContent: async () => ({
    content: disk.content,
    isBinary: false
  })
}))
// The tab's host resolves as this machine; which host owns a file is not what these tests exercise.
vi.mock('@/lib/editor/file-operations/editor-file-operation-owner', async (importOriginal) => ({
  ...(await importOriginal<typeof FileOperationOwner>()),
  acquireEditorFileOperation: () => ({
    context: { target: { kind: 'local' }, connectionId: undefined },
    provenance: undefined,
    assertCurrent: () => {}
  })
}))

const tab: OpenFile = {
  id: '/repo/train.ipynb',
  filePath: '/repo/train.ipynb',
  relativePath: 'train.ipynb',
  worktreeId: '',
  language: 'notebook',
  mode: 'edit',
  isDirty: false
}
// Past the Source limit and not valid JSON: only Source can repair it.
const grownDraft = `{"cells": [${' '.repeat(MAX_NOTEBOOK_SOURCE_VIEW_CHARS)}`

/** The editor panel's real content owner and loader, reporting the view its tab gets. */
function NotebookPanel({ activeFileId, isVisible }: { activeFileId: string; isVisible: boolean }) {
  const openFiles = useAppStore((s) => s.openFiles)
  const markdownViewMode = useAppStore((s) => s.markdownViewMode)
  const editorViewMode = useAppStore((s) => s.editorViewMode)
  const activeFile = openFiles.find((file) => file.id === activeFileId) ?? null
  const { fileContents } = useEditorPanelContentState({
    activeFile,
    isVisible,
    isChangesMode: false,
    openFiles,
    gitStatusEntries: undefined,
    editorViewMode
  })
  const loaded = activeFile ? fileContents[activeFile.id] : undefined
  // A failed read shows as 'error', so no assertion can pass on an empty tab.
  const view = loaded?.loadError
    ? 'error'
    : activeFile && loaded && !loaded.isStale
      ? getEditorPanelRenderModel({
          activeFile,
          fileContents,
          editorDrafts: {},
          gitStatusEntries: undefined,
          gitBranchEntries: undefined,
          markdownViewMode,
          markdownRichModeSizeOverridden: false,
          isChangesMode: false,
          canOpenWorkspaceFileBrowser: true
        }).mdViewMode
      : 'loading'
  return (
    <div data-testid="view" data-length={loaded?.content.length} data-error={loaded?.loadError}>
      {view}
    </div>
  )
}
vi.mock('../EditorPanel', () => ({ default: NotebookPanel }))

function slot(isVisible: boolean) {
  return (
    <TabGroupEditorSlot
      activeFileId={tab.id}
      activeViewStateId={tab.id}
      isVisible={isVisible}
      isFocused={isVisible}
      markdownAnnotationsEnabled={false}
      attachEditorFileDropOwner={() => {}}
    />
  )
}

const view = () => screen.queryByTestId('view')?.textContent ?? 'unmounted'

beforeEach(() => {
  disk.content = '{"cells":[]}'
  useAppStore.setState({
    openFiles: [tab],
    markdownViewMode: { [tab.id]: 'source' },
    notebookSourceSessions: {}
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  useAppStore.setState({
    openFiles: [],
    markdownViewMode: {},
    notebookSourceSessions: {}
  })
})

/** The Source draft grows past the limit as invalid JSON and is saved from Source. */
async function saveGrownDraftFromSource(): Promise<void> {
  await waitFor(() => expect(view()).toBe('source'))
  disk.content = grownDraft
  act(() => {
    window.dispatchEvent(
      new CustomEvent(ORCA_EDITOR_FILE_SAVED_EVENT, {
        detail: { fileId: tab.id, content: grownDraft }
      })
    )
  })
  expect(view()).toBe('source')
  await waitFor(() => expect(useAppStore.getState().notebookSourceSessions[tab.id]).toBeDefined())
}

/** Hidden past the parking delay, the slot unmounts the panel; showing it mounts a new one. */
async function parkAndReveal(rerender: (ui: React.ReactElement) => void): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  rerender(slot(false))
  act(() => {
    vi.advanceTimersByTime(60_000)
  })
  expect(view()).toBe('unmounted')
  vi.useRealTimers()
  rerender(slot(true))
}

it('keeps a saved oversized Source tab in Source after hidden-editor parking remounts its panel', async () => {
  const { rerender } = render(slot(true))
  await saveGrownDraftFromSource()
  await parkAndReveal(rerender)
  await waitFor(() => expect(view()).toBe('source'))
})

it('keeps it in Source after the panel unmounts for a terminal and mounts again', async () => {
  const first = render(slot(true))
  await saveGrownDraftFromSource()
  first.unmount()
  render(slot(true))
  await waitFor(() => expect(view()).toBe('source'))
})

it('opens the notebook view when the disk text changed while the panel was gone', async () => {
  const { rerender } = render(slot(true))
  await saveGrownDraftFromSource()
  disk.content = `${grownDraft} `
  await parkAndReveal(rerender)
  await waitFor(() => expect(view()).toBe('rich'))
  expect(useAppStore.getState().notebookSourceSessions[tab.id]).toBeUndefined()
})

it('opens an oversized notebook with no session in the notebook view', async () => {
  disk.content = grownDraft
  render(slot(true))
  await waitFor(() => expect(view()).toBe('rich'))
})

it('ends the session on leaving Source and on closing the tab', async () => {
  render(slot(true))
  await saveGrownDraftFromSource()
  act(() => useAppStore.getState().setMarkdownViewMode(tab.id, 'rich'))
  expect(useAppStore.getState().notebookSourceSessions[tab.id]).toBeUndefined()

  act(() => useAppStore.getState().setMarkdownViewMode(tab.id, 'source'))
  disk.content = '{"cells":[]}'
  await saveGrownDraftFromSource()
  act(() => useAppStore.getState().closeFile(tab.id))
  await waitFor(() => expect(useAppStore.getState().notebookSourceSessions[tab.id]).toBeUndefined())
})
