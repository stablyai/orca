import { describe, expect, it } from 'vitest'
import type { OpenFile } from '../types/open-file'
import { layoutEditorViewOfOpenFile, openFileOfLayoutEditorView } from './open-file-layout-view'

// A window rebuilds a diff tab from the layout view, so whatever the view drops is lost for the
// rebuilt tab — the repository a nested diff reads included.

function diffFile(repoPath?: string): OpenFile {
  return {
    id: 'tab-1',
    filePath: '/work/app/pkg/sub/src/a.ts',
    relativePath: 'pkg/sub/src/a.ts',
    worktreeId: 'repo1::/work/app',
    language: 'typescript',
    isDirty: false,
    mode: 'diff',
    diffSource: 'commit',
    ...(repoPath !== undefined && { repoPath })
  }
}

describe('open-file layout view', () => {
  it('TC-010-1 正常：差异标签往返后保留仓库路径', () => {
    const view = layoutEditorViewOfOpenFile(diffFile('pkg/sub'))
    if (view === null) {
      throw new Error('a diff file always has a layout view')
    }

    const rebuilt = openFileOfLayoutEditorView(view, {
      entityId: 'tab-1',
      worktreeId: 'repo1::/work/app'
    })

    expect(rebuilt.mode).toBe('diff')
    expect(rebuilt.repoPath).toBe('pkg/sub')
  })

  it('TC-010-2 边界：工作区根仓库（无 repoPath）往返后仍不带仓库路径', () => {
    const view = layoutEditorViewOfOpenFile(diffFile())
    if (view === null) {
      throw new Error('a diff file always has a layout view')
    }
    const rebuilt = openFileOfLayoutEditorView(view, {
      entityId: 'tab-1',
      worktreeId: 'repo1::/work/app'
    })

    expect(rebuilt.repoPath).toBeUndefined()
  })
})
