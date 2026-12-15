import { describe, expect, it } from 'vitest'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { NOTEBOOK_RAW_TEXT_MAX_CHARS } from '../../../../../shared/editor/notebooks/notebook-size-limits'
import { getEditorPanelRenderModel } from './editor-panel-render-model'

const notebookTab: OpenFile = {
  id: 'nb',
  filePath: '/repo/train.ipynb',
  relativePath: 'train.ipynb',
  worktreeId: 'wt',
  language: 'notebook',
  isDirty: false,
  mode: 'edit'
}

function modelFor(content: string) {
  return getEditorPanelRenderModel({
    activeFile: notebookTab,
    fileContents: { nb: { content, isBinary: false } },
    editorDrafts: {},
    gitStatusEntries: undefined,
    gitBranchEntries: undefined,
    markdownViewMode: { nb: 'source' },
    markdownRichModeSizeOverridden: false,
    isChangesMode: false,
    hasGitBaseline: true,
    canOpenWorkspaceFileBrowser: true
  })
}

describe('notebooks over the text file limit', () => {
  it('opens a larger notebook in the notebook view with no Source toggle', () => {
    const model = modelFor(' '.repeat(NOTEBOOK_RAW_TEXT_MAX_CHARS + 1))
    expect(model.mdViewMode).toBe('rich')
    expect(model.hasEditorToggle).toBe(false)
  })
})
