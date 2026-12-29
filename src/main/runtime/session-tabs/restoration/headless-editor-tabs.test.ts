import { describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import {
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
            isPinned: true,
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
        { discardUnsavedDraft: true }
      )
    ).toBeNull()

    // Retiring one split view keeps the surviving tab and its unsaved draft without force.
    const afterSplitClose = retireHeadlessEditorTab(session, WORKTREE_ID, {
      id: 'tab-split',
      filePath: file.filePath
    })
    expect(afterSplitClose?.unifiedTabs?.[WORKTREE_ID]?.map((t) => t.id)).toEqual([
      'tab-replacement'
    ])
    expect(afterSplitClose?.openFilesByWorktree?.[WORKTREE_ID]?.[0]?.dirtyDraftContent).toBe(
      '# Draft'
    )

    const last = { id: 'tab-replacement', filePath: file.filePath }
    expect(() =>
      retireHeadlessEditorTab(afterSplitClose!, WORKTREE_ID, last, { discardUnsavedDraft: true })
    ).toThrow('session_tab_close_pinned')
    expect(() =>
      retireHeadlessEditorTab(afterSplitClose!, WORKTREE_ID, last, { pinConfirmed: true })
    ).toThrow(HEADLESS_EDITOR_UNSAVED_DRAFT_ERROR)
    const discarded = retireHeadlessEditorTab(afterSplitClose!, WORKTREE_ID, last, {
      pinConfirmed: true,
      discardUnsavedDraft: true
    })
    expect(discarded?.unifiedTabs?.[WORKTREE_ID]).toEqual([])
    expect(discarded?.openFilesByWorktree?.[WORKTREE_ID]).toEqual([])
  })
})
