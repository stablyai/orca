import { describe, expect, it } from 'vitest'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getEditorPanelRenderModel } from './editor-panel-render-model'

function makeMarkdownFile(conflict?: OpenFile['conflict']): OpenFile {
  return {
    id: '/repo/README.md',
    filePath: '/repo/README.md',
    relativePath: 'README.md',
    worktreeId: 'wt-1',
    language: 'markdown',
    isDirty: false,
    mode: 'edit',
    conflict
  }
}

describe('getEditorPanelRenderModel markdown conflict gating', () => {
  // Why: unresolved conflicts fall back to editable Monaco, so Preview must not be offered or selected.
  it('forces Source and omits Preview while a Markdown conflict is unresolved, then restores Preview once resolved', () => {
    const unresolvedFile = makeMarkdownFile({
      kind: 'conflict-editable',
      conflictKind: 'both_modified',
      conflictStatus: 'unresolved',
      conflictStatusSource: 'git'
    })
    const fileContents = {
      [unresolvedFile.id]: {
        content: '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\n',
        isBinary: false
      }
    }

    const unresolvedModel = getEditorPanelRenderModel({
      activeFile: unresolvedFile,
      fileContents,
      editorDrafts: {},
      gitStatusEntries: undefined,
      gitBranchEntries: undefined,
      markdownViewMode: { [unresolvedFile.id]: 'preview' },
      markdownDefaultViewMode: 'rich',
      markdownRichModeSizeOverridden: false,
      isChangesMode: false,
      canOpenWorkspaceFileBrowser: true
    })

    expect(unresolvedModel.availableEditorToggleModes).toEqual(['source', 'changes'])
    expect(unresolvedModel.mdViewMode).toBe('source')
    expect(unresolvedModel.effectiveToggleValue).toBe('source')
    expect(unresolvedModel.inlineMarkdownRenderState).toBeNull()

    const resolvedFile = makeMarkdownFile({
      kind: 'conflict-editable',
      conflictKind: 'both_modified',
      conflictStatus: 'resolved_locally',
      conflictStatusSource: 'session'
    })
    const resolvedModel = getEditorPanelRenderModel({
      activeFile: resolvedFile,
      fileContents,
      editorDrafts: {},
      gitStatusEntries: undefined,
      gitBranchEntries: undefined,
      markdownViewMode: { [resolvedFile.id]: 'preview' },
      markdownDefaultViewMode: 'rich',
      markdownRichModeSizeOverridden: false,
      isChangesMode: false,
      canOpenWorkspaceFileBrowser: true
    })

    expect(resolvedModel.availableEditorToggleModes).toEqual([
      'source',
      'rich',
      'preview',
      'changes'
    ])
    expect(resolvedModel.mdViewMode).toBe('preview')
    expect(resolvedModel.effectiveToggleValue).toBe('preview')
    expect(resolvedModel.inlineMarkdownRenderState).toEqual({
      renderMode: 'preview',
      richModeUnsupportedMessage: null
    })
  })
})
