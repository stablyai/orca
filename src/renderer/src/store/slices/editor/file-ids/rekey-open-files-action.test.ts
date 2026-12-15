import { expect, it } from 'vitest'
import { workspaceEditorFiles } from '../tabs/workspace-editor-files'
import {
  NOTES_RENAME,
  PLACEMENT_WORKSPACE,
  storeWithPlacedNotesFile
} from './placed-file-rename.test-fixture'

it('keeps a renamed editor attached to its placement when the file belongs to another worktree', () => {
  const store = storeWithPlacedNotesFile()
  const [tab] = store.getState().unifiedTabsByWorktree[PLACEMENT_WORKSPACE]

  expect(store.getState().rekeyOpenFilesForPathChange({ rekeys: [NOTES_RENAME] })).toEqual({
    ok: true
  })

  const { openFiles, unifiedTabsByWorktree, tabBarOrderByWorktree } = store.getState()
  const placedTabs = unifiedTabsByWorktree[PLACEMENT_WORKSPACE]
  expect(workspaceEditorFiles(openFiles, placedTabs)).toMatchObject([
    { id: '/repo/renamed.txt', filePath: '/repo/renamed.txt', worktreeId: 'wt-1' }
  ])
  expect(placedTabs).toMatchObject([{ id: tab.id, entityId: '/repo/renamed.txt' }])
  expect(tabBarOrderByWorktree[PLACEMENT_WORKSPACE]).toEqual(['/repo/renamed.txt'])
})
