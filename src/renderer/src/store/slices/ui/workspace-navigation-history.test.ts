import { describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { makeFolderWorkspace } from '../../folder-workspaces/folder-workspace.test-fixture'
import { createUIStore } from './ui-slice-test-harness'
import {
  canGoForwardWorktreeHistory,
  findNextLiveWorktreeHistoryIndex,
  findPrevLiveWorktreeHistoryIndex
} from './workspace-navigation-history'

describe('workspace navigation history', () => {
  it('skips revisits of the current workspace left behind by a removed one', () => {
    const store = createUIStore()
    const [c, a, b] = ['c', 'a', 'b'].map((id) => makeFolderWorkspace({ id }))
    store.setState({ folderWorkspaces: [c, a, b] })
    for (const ws of [c, a, b, a]) {
      store.getState().recordWorktreeVisit(folderWorkspaceKey(ws.id))
    }
    store.setState({ folderWorkspaces: [c, a] })

    expect(findPrevLiveWorktreeHistoryIndex(store.getState())).toBe(0)

    store.setState({ worktreeNavHistoryIndex: 1 })
    expect(findNextLiveWorktreeHistoryIndex(store.getState())).toBeNull()
    expect(canGoForwardWorktreeHistory(store.getState())).toBe(false)
  })
})
