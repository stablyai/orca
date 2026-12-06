import { expect, it } from 'vitest'
import type { MarkdownViewMode, OpenFile } from '@/store/slices/editor/types/open-file'
import type { ActivePluginCustomEditor } from '@/store/plugins/file-editors/plugin-custom-editors'
import { MAX_NOTEBOOK_SOURCE_VIEW_CHARS } from '../../../../../shared/editor/notebooks/notebook-file-size-limit'
import type { FileContent } from '../loading/editor-panel-content-types'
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

const textPlugin: ActivePluginCustomEditor = {
  id: 'json-view',
  title: 'JSON view',
  extensions: ['.ipynb'],
  filenames: [],
  priority: 'option',
  contentKind: 'text',
  key: 'plugin:json-view',
  pluginKey: 'plugin',
  pluginName: 'Plugin'
}

function model(loaded: FileContent, storedMode?: MarkdownViewMode, draft?: string) {
  return getEditorPanelRenderModel({
    activeFile: notebookTab,
    fileContents: { [notebookTab.id]: loaded },
    editorDrafts: draft === undefined ? {} : { [notebookTab.id]: draft },
    gitStatusEntries: undefined,
    gitBranchEntries: undefined,
    markdownViewMode: storedMode ? { [notebookTab.id]: storedMode } : {},
    markdownRichModeSizeOverridden: false,
    isChangesMode: false,
    canOpenWorkspaceFileBrowser: true,
    customEditors: [textPlugin],
    customEditorChoice: textPlugin.key
  })
}

const small = '{"cells":[]}'
const large = ' '.repeat(MAX_NOTEBOOK_SOURCE_VIEW_CHARS + 1)

it('opens a notebook past the limit in the notebook view, with Source shown but disabled', () => {
  const opened = model({ content: small, isBinary: false }, 'source')
  expect(opened.mdViewMode).toBe('source')
  expect(opened.isNotebookSourceTooLarge).toBe(false)

  // Whatever view was last chosen, including Source.
  for (const stored of [undefined, 'rich', 'source'] as const) {
    const read = model({ content: large, isBinary: false }, stored)
    expect(read.mdViewMode).toBe('rich')
    expect(read.availableEditorToggleModes).toContain('source')
    expect(read.isNotebookSourceTooLarge).toBe(true)
  }
})

it('keeps a Source tab with unsaved edits in Source, whatever their size or the disk text', () => {
  // Typing or pasting past the limit leaves the open draft where it is.
  const drafting = model({ content: small, isBinary: false }, 'source', large)
  expect(drafting.mdViewMode).toBe('source')
  expect(drafting.isNotebookSourceTooLarge).toBe(false)

  // Save A lands after newer edit B was typed: A is now the oversized disk text, B is still
  // unsaved. B stays in Source, where it can be fixed and saved.
  const savedUnderNewerEdit = model({ content: large, isBinary: false }, 'source', `${large}B`)
  expect(savedUnderNewerEdit.mdViewMode).toBe('source')
  expect(savedUnderNewerEdit.isNotebookSourceTooLarge).toBe(false)
  expect(savedUnderNewerEdit.availableEditorToggleModes).toContain('source')

  // Once nothing is unsaved, the oversized disk text opens in the notebook view, Source disabled.
  const saved = model({ content: large, isBinary: false }, 'source')
  expect(saved.mdViewMode).toBe('rich')
  expect(saved.isNotebookSourceTooLarge).toBe(true)

  // Unsaved edits outside Source don't turn Source on for oversized disk text.
  const richDraft = model({ content: large, isBinary: false }, 'rich', `${large}B`)
  expect(richDraft.mdViewMode).toBe('rich')
  expect(richDraft.isNotebookSourceTooLarge).toBe(true)
})

it('turns Source off one character past the limit, not at it', () => {
  const atLimit = ' '.repeat(MAX_NOTEBOOK_SOURCE_VIEW_CHARS)
  const at = model({ content: atLimit, isBinary: false }, 'source')
  expect(at.mdViewMode).toBe('source')
  expect(at.isNotebookSourceTooLarge).toBe(false)
  const past = model({ content: `${atLimit} `, isBinary: false }, 'source')
  expect(past.mdViewMode).toBe('rich')
  expect(past.isNotebookSourceTooLarge).toBe(true)
})

it('never hands an oversized notebook to a text plugin, saved or drafted', () => {
  expect(model({ content: small, isBinary: false }).activeCustomEditor?.key).toBe(textPlugin.key)
  for (const oversized of [
    model({ content: large, isBinary: false }),
    model({ content: large, isBinary: false }, 'source'),
    // An unsaved draft grown past the limit counts too.
    model({ content: small, isBinary: false }, 'source', large)
  ]) {
    expect(oversized.activeCustomEditor).toBeNull()
    expect(oversized.customEditors).toEqual([])
  }
})
