import { describe, expect, it } from 'vitest'
import { LayoutApplyParams } from '#shared/rpc-contract/workspace-layout/workspace-layout-params'
import type { OpenFile } from '../types/open-file'
import { editorTabContent } from './editor-tab-open-through-layout-owner'
import { openFileOfLayoutEditorView } from './open-file-layout-view'

const COMPANION_WORKTREE_ID = 'repo-b::/work/task/repo-b'
const TASK_WORKSPACE_ID = 'repo-a::/work/task'

const companionEditFile: OpenFile = {
  id: '/work/task/repo-b/src/app.ts',
  filePath: '/work/task/repo-b/src/app.ts',
  relativePath: 'src/app.ts',
  worktreeId: COMPANION_WORKTREE_ID,
  language: 'typescript',
  isDirty: false,
  mode: 'edit'
}

describe('cross-workspace edit tab layout view', () => {
  it('produces an openEditorTab payload accepted by LayoutApplyParams when opening a companion repo file in a task workspace', () => {
    const content = editorTabContent(companionEditFile, TASK_WORKSPACE_ID)

    expect(content.file).toBeUndefined()
    expect(content.view).toEqual({
      view: { mode: 'edit' },
      file: {
        worktreeId: COMPANION_WORKTREE_ID,
        filePath: companionEditFile.filePath,
        relativePath: companionEditFile.relativePath,
        language: companionEditFile.language
      }
    })

    const parsed = LayoutApplyParams.parse({
      command: {
        type: 'openEditorTab',
        workspace: TASK_WORKSPACE_ID,
        tabId: 'tab-edit-1',
        fileId: companionEditFile.id,
        contentType: 'editor',
        ...content
      }
    })
    expect(parsed.command).toMatchObject({
      type: 'openEditorTab',
      workspace: TASK_WORKSPACE_ID,
      view: content.view
    })

    const rebuilt = openFileOfLayoutEditorView(content.view!, {
      entityId: companionEditFile.id,
      worktreeId: TASK_WORKSPACE_ID
    })
    expect(rebuilt).toMatchObject({
      id: companionEditFile.id,
      worktreeId: COMPANION_WORKTREE_ID,
      filePath: companionEditFile.filePath,
      relativePath: companionEditFile.relativePath,
      mode: 'edit'
    })
  })
})
