import type { StoreApi } from 'zustand/vanilla'
import type { AppState } from '../../../types'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import type { OpenFilePathRekey } from '../types/open-file-path-rekey'

export const PLACEMENT_WORKSPACE = 'folder:parent'

export const NOTES_RENAME: OpenFilePathRekey = {
  oldFileId: '/repo/notes.txt',
  newFileId: '/repo/renamed.txt',
  oldFilePath: '/repo/notes.txt',
  newFilePath: '/repo/renamed.txt',
  newRelativePath: 'renamed.txt'
}

/** wt-1's notes.txt placed in a folder workspace it does not belong to (hydrated main-owned layout). */
export function storeWithPlacedNotesFile(): StoreApi<AppState> {
  const store = createEditorTabsStore()
  const groupId = 'group-placement'
  const tabId = 'tab-placed-notes'
  store.setState({
    activeWorktreeId: PLACEMENT_WORKSPACE,
    openFiles: [
      {
        id: NOTES_RENAME.oldFileId,
        filePath: NOTES_RENAME.oldFilePath,
        relativePath: 'notes.txt',
        worktreeId: 'wt-1',
        language: 'plaintext',
        isDirty: false,
        mode: 'edit'
      }
    ],
    groupsByWorktree: {
      [PLACEMENT_WORKSPACE]: [
        {
          id: groupId,
          worktreeId: PLACEMENT_WORKSPACE,
          activeTabId: tabId,
          tabOrder: [tabId]
        }
      ]
    },
    layoutByWorktree: {
      [PLACEMENT_WORKSPACE]: { type: 'leaf', groupId }
    },
    unifiedTabsByWorktree: {
      [PLACEMENT_WORKSPACE]: [
        {
          id: tabId,
          entityId: NOTES_RENAME.oldFileId,
          groupId,
          worktreeId: PLACEMENT_WORKSPACE,
          contentType: 'editor',
          label: 'notes.txt',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    tabBarOrderByWorktree: {
      [PLACEMENT_WORKSPACE]: [NOTES_RENAME.oldFileId]
    },
    activeGroupIdByWorktree: {
      [PLACEMENT_WORKSPACE]: groupId
    },
    activeTabIdByWorktree: {
      [PLACEMENT_WORKSPACE]: tabId
    },
    activeFileIdByWorktree: {
      [PLACEMENT_WORKSPACE]: NOTES_RENAME.oldFileId
    }
  })
  return store
}
