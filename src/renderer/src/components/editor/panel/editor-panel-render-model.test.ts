import { describe, expect, it } from 'vitest'
import type { ActivePluginCustomEditor } from '@/store/plugins/file-editors/plugin-custom-editors'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { NOTEBOOK_RAW_TEXT_MAX_CHARS } from '../../../../../shared/editor/notebooks/notebook-size-limits'
import type { DiffContent } from '../loading/editor-panel-content-types'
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

function editor(fields: Partial<ActivePluginCustomEditor> = {}): ActivePluginCustomEditor {
  return {
    id: 'bpmn',
    title: 'BPMN',
    extensions: ['.bpmn'],
    filenames: [],
    priority: 'default',
    key: 'acme.bpmn/bpmn',
    pluginKey: 'acme.bpmn',
    pluginName: 'BPMN',
    ...fields
  }
}

const diffTab: OpenFile = {
  id: 'diff:unstaged:process.bpmn',
  filePath: '/repo/process.bpmn',
  relativePath: 'process.bpmn',
  worktreeId: 'wt',
  language: 'xml',
  isDirty: false,
  mode: 'diff',
  diffSource: 'unstaged'
}

const textDiff: DiffContent = {
  kind: 'text',
  originalContent: '<before/>',
  modifiedContent: '<after/>',
  originalIsBinary: false,
  modifiedIsBinary: false
}

function model({
  file = diffTab,
  diffContent = textDiff,
  editors = [editor({ diff: true })],
  choice
}: {
  file?: OpenFile
  diffContent?: DiffContent
  editors?: ActivePluginCustomEditor[]
  choice?: string
} = {}) {
  return getEditorPanelRenderModel({
    activeFile: file,
    fileContents: {},
    editorDrafts: {},
    gitStatusEntries: undefined,
    gitBranchEntries: undefined,
    markdownViewMode: {},
    markdownRichModeSizeOverridden: false,
    isChangesMode: false,
    canOpenWorkspaceFileBrowser: false,
    hasGitBaseline: true,
    customEditors: editors,
    customEditorChoice: choice,
    diffContent
  })
}

describe('custom editors in a diff tab', () => {
  it('offers a diff editor beside Orca diff, which stays the default until picked', () => {
    const offered = model()
    expect(offered.availableEditorToggleModes).toEqual(['plugin-editor:acme.bpmn/bpmn', 'edit'])
    expect(offered.activeCustomEditor).toBeNull()
    expect(offered.isDiffSurface).toBe(true)

    const picked = model({ choice: 'acme.bpmn/bpmn' })
    expect(picked.activeCustomEditor?.key).toBe('acme.bpmn/bpmn')
    expect(picked.isDiffSurface).toBe(false)
  })

  it('offers only editors that opted into diffs, and only for a diff that loaded', () => {
    expect(model().customEditors).toHaveLength(1)
    expect(model({ editors: [editor()] }).customEditors).toEqual([])
    expect(
      model({ diffContent: { ...textDiff, loadError: 'Error loading diff' } }).customEditors
    ).toEqual([])
  })

  it('offers no editor when a rename brings in a file it does not open', () => {
    const renamed = (branchOldPath: string) =>
      model({
        file: { ...diffTab, diffSource: 'staged', branchOldPath },
        diffContent: { ...textDiff, readWithOldPath: branchOldPath }
      }).customEditors
    expect(renamed('notes.txt')).toEqual([])
    expect(renamed('old-process.bpmn')).toHaveLength(1)
  })

  it('offers no editor while the diff on screen was read for a rename that went away', () => {
    const staleRename = { ...textDiff, readWithOldPath: 'notes.txt' }
    expect(
      model({ file: { ...diffTab, diffSource: 'staged' }, diffContent: staleRename }).customEditors
    ).toEqual([])
  })
})
