import { describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { PersistedOpenFile } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  buildHeadlessMobileSessionEditorTabs,
  HEADLESS_EDITOR_UNSAVED_DRAFT_ERROR,
  retireHeadlessEditorTab
} from './headless-editor-tabs'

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

describe('retireHeadlessEditorTab', () => {
  it('binds retirement to exact tab identity and preserves shared drafts across split views', () => {
    const file = markdownFile('notes.md', { dirtyDraftContent: '# Draft' })
    const session = {
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: { [WORKTREE_ID]: [file] },
      unifiedTabs: {
        [WORKTREE_ID]: [
          {
            id: 'tab-replacement',
            entityId: file.filePath,
            groupId: 'g-1',
            worktreeId: WORKTREE_ID,
            contentType: 'editor' as const,
            label: 'notes.md',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          },
          {
            id: 'tab-split',
            entityId: file.filePath,
            groupId: 'g-2',
            worktreeId: WORKTREE_ID,
            contentType: 'editor' as const,
            label: 'notes.md',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 2
          }
        ]
      }
    }

    // Stale tab id from before replacement must never touch the replacement tab or its draft.
    expect(
      retireHeadlessEditorTab(
        session,
        WORKTREE_ID,
        { id: 'tab-orig', filePath: file.filePath },
        true
      )
    ).toBeNull()

    // Retiring one split view keeps the surviving tab and its unsaved draft without force.
    const afterSplitClose = retireHeadlessEditorTab(
      session,
      WORKTREE_ID,
      { id: 'tab-split', filePath: file.filePath },
      false
    )
    expect(afterSplitClose?.unifiedTabs?.[WORKTREE_ID]?.map((t) => t.id)).toEqual([
      'tab-replacement'
    ])
    expect(afterSplitClose?.openFilesByWorktree?.[WORKTREE_ID]?.[0]?.dirtyDraftContent).toBe(
      '# Draft'
    )

    // Retiring the last view refuses without force, then drops both when forced.
    expect(() =>
      retireHeadlessEditorTab(
        afterSplitClose!,
        WORKTREE_ID,
        { id: 'tab-replacement', filePath: file.filePath },
        false
      )
    ).toThrow(HEADLESS_EDITOR_UNSAVED_DRAFT_ERROR)

    const afterForceClose = retireHeadlessEditorTab(
      afterSplitClose!,
      WORKTREE_ID,
      { id: 'tab-replacement', filePath: file.filePath },
      true
    )
    expect(afterForceClose?.unifiedTabs?.[WORKTREE_ID]).toEqual([])
    expect(afterForceClose?.openFilesByWorktree?.[WORKTREE_ID]).toEqual([])
  })
})
