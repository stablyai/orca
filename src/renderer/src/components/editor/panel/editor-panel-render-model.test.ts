import { expect, it } from 'vitest'
import type { MarkdownViewMode, OpenFile } from '@/store/slices/editor/types/open-file'
import {
  MAX_NOTEBOOK_SOURCE_VIEW_CHARS,
  opensNotebookOutOfSource
} from '../../../../../shared/editor/notebooks/notebook-file-size-limit'
import { getEditorPanelRenderModel } from './editor-panel-render-model'

const notebookTab: OpenFile = {
  id: '/repo/train.ipynb',
  filePath: '/repo/train.ipynb',
  relativePath: 'train.ipynb',
  worktreeId: 'wt',
  language: 'notebook',
  mode: 'edit',
  isDirty: false
}

function model(content: string, storedMode?: MarkdownViewMode) {
  return getEditorPanelRenderModel({
    activeFile: notebookTab,
    fileContents: { [notebookTab.id]: { content, isBinary: false } },
    editorDrafts: {},
    gitStatusEntries: undefined,
    gitBranchEntries: undefined,
    markdownViewMode: storedMode ? { [notebookTab.id]: storedMode } : {},
    markdownRichModeSizeOverridden: false,
    isChangesMode: false,
    canOpenWorkspaceFileBrowser: true
  })
}

const large = ' '.repeat(MAX_NOTEBOOK_SOURCE_VIEW_CHARS + 1)

it('keeps a notebook past the text-file limit out of the raw JSON editor', () => {
  const small = model('{"cells":[]}', 'source')
  expect(small.mdViewMode).toBe('source')
  expect(small.availableEditorToggleModes).toContain('source')

  // Opening one that was last shown as Source switches the tab out of Source before it renders.
  expect(opensNotebookOutOfSource(notebookTab.filePath, large, false)).toBe(true)
  expect(opensNotebookOutOfSource(notebookTab.filePath, '{"cells":[]}', false)).toBe(false)
  expect(opensNotebookOutOfSource('/repo/train.json', large, false)).toBe(false)
  for (const opened of [model(large), model(large, 'rich')]) {
    expect(opened.mdViewMode).toBe('rich')
    expect(opened.availableEditorToggleModes).not.toContain('source')
    expect(opened.hasEditorToggle).toBe(false)
  }
})

it('keeps a Source tab whose draft grew past the limit in Source after a save or reload', () => {
  // A save stores the grown text as the file's content; the tab stays where it can be fixed.
  expect(opensNotebookOutOfSource(notebookTab.filePath, large, true)).toBe(false)
  const saved = model(large, 'source')
  expect(saved.mdViewMode).toBe('source')
  expect(saved.availableEditorToggleModes).toContain('source')
})
