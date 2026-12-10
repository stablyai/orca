import { describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { PersistedOpenFile } from '../../../../shared/workspace-session/workspace-session-state-types'
import { buildHeadlessMobileSessionEditorTabs } from './headless-editor-tabs'

const WORKTREE_ID = 'repo::/repo'

function markdownFile(name: string, extra: Partial<PersistedOpenFile> = {}): PersistedOpenFile {
  return {
    filePath: `/repo/${name}`,
    relativePath: name,
    worktreeId: WORKTREE_ID,
    language: 'markdown',
    ...extra
  }
}

describe('buildHeadlessMobileSessionEditorTabs', () => {
  it('lists a restored untitled note as untitled, so a phone cannot save it unnamed', () => {
    const tabs = buildHeadlessMobileSessionEditorTabs(WORKTREE_ID, {
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: {
        [WORKTREE_ID]: [markdownFile('untitled.md', { isUntitled: true }), markdownFile('notes.md')]
      }
    })

    expect(tabs.map((tab) => tab.type === 'markdown' && tab.isUntitled)).toEqual([true, undefined])
  })
})
