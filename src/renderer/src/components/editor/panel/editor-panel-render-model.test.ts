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

it('keeps a notebook past the limit out of Source unless its own Source session saved it', () => {
  const opened = model({ content: small, isBinary: false }, 'source')
  expect(opened.mdViewMode).toBe('source')
  expect(opened.availableEditorToggleModes).toContain('source')

  // A fresh read, retry or external growth carries no session, whatever view was last chosen.
  for (const stored of [undefined, 'rich', 'source'] as const) {
    const read = model({ content: large, isBinary: false }, stored)
    expect(read.mdViewMode).toBe('rich')
    expect(read.availableEditorToggleModes).not.toContain('source')
  }

  // The tab's live Source session saved this text: it stays in Source to be repaired.
  const session = model({ content: large, isBinary: false, sourceSessionText: large }, 'source')
  expect(session.mdViewMode).toBe('source')
  expect(session.availableEditorToggleModes).toContain('source')

  // Leaving Source ends it; the session text alone does not reopen Source.
  const left = model({ content: large, isBinary: false, sourceSessionText: large }, 'rich')
  expect(left.mdViewMode).toBe('rich')
  expect(left.availableEditorToggleModes).not.toContain('source')
})

it('never hands an oversized notebook to a text plugin, even inside a Source session', () => {
  expect(model({ content: small, isBinary: false }).activeCustomEditor?.key).toBe(textPlugin.key)
  for (const oversized of [
    model({ content: large, isBinary: false }),
    model({ content: large, isBinary: false, sourceSessionText: large }, 'source'),
    // An unsaved draft grown past the limit counts too.
    model({ content: small, isBinary: false }, 'source', large)
  ]) {
    expect(oversized.activeCustomEditor).toBeNull()
    expect(oversized.customEditors).toEqual([])
  }
})
