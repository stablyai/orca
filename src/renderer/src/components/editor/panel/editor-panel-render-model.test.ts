import { expect, it } from 'vitest'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { MAX_NOTEBOOK_SOURCE_VIEW_CHARS } from '../../../../../shared/editor/notebooks/notebook-file-size-limit'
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

function model(content: string, draft?: string) {
  return getEditorPanelRenderModel({
    activeFile: notebookTab,
    fileContents: { [notebookTab.id]: { content, isBinary: false } },
    editorDrafts: draft === undefined ? {} : { [notebookTab.id]: draft },
    gitStatusEntries: undefined,
    gitBranchEntries: undefined,
    // The user last chose the raw JSON view for this tab.
    markdownViewMode: { [notebookTab.id]: 'source' },
    markdownRichModeSizeOverridden: false,
    isChangesMode: false,
    canOpenWorkspaceFileBrowser: true
  })
}

it('keeps a notebook past the text-file limit out of the raw JSON editor', () => {
  const small = model('{"cells":[]}')
  expect(small.mdViewMode).toBe('source')
  expect(small.availableEditorToggleModes).toContain('source')

  const large = model(' '.repeat(MAX_NOTEBOOK_SOURCE_VIEW_CHARS + 1))
  expect(large.mdViewMode).toBe('rich')
  expect(large.availableEditorToggleModes).not.toContain('source')
  expect(large.hasEditorToggle).toBe(false)

  // A Source draft that grows past the limit, perhaps as invalid JSON, stays in Source to be fixed.
  const grownDraft = model('{"cells":[]}', ' '.repeat(MAX_NOTEBOOK_SOURCE_VIEW_CHARS + 1))
  expect(grownDraft.mdViewMode).toBe('source')
})
