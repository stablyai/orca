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

/** wt-1's notes.txt opened in a folder workspace it does not belong to. */
export function storeWithPlacedNotesFile(): StoreApi<AppState> {
  const store = createEditorTabsStore()
  store.setState({ activeWorktreeId: PLACEMENT_WORKSPACE })
  store.getState().openFile(
    {
      filePath: NOTES_RENAME.oldFilePath,
      relativePath: 'notes.txt',
      worktreeId: 'wt-1',
      language: 'plaintext',
      mode: 'edit'
    },
    { placementWorkspaceId: PLACEMENT_WORKSPACE, preview: false }
  )
  return store
}
