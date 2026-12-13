import { describe, expect, it } from 'vitest'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { retireTerminalSurfaceFromPersistence } from './mobile-session-terminal-persistence-retirement'

const WORKTREE = 'repo::/work'
const TAB = '11111111-1111-4111-8111-111111111111'
const TREE_LEAF = '22222222-2222-4222-8222-222222222222'
const BOUND_LEAF = '33333333-3333-4333-8333-333333333333'

describe('retireTerminalSurfaceFromPersistence', () => {
  it('keeps the tab of a live pane bound outside the tree when its sibling retires', () => {
    const tab = {
      id: TAB,
      ptyId: 'pty-tree',
      worktreeId: WORKTREE,
      title: 'Terminal',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [WORKTREE]: [tab] },
      terminalLayoutsByTabId: {
        [TAB]: {
          root: { type: 'leaf', leafId: TREE_LEAF },
          activeLeafId: TREE_LEAF,
          expandedLeafId: null,
          ptyIdsByLeafId: { [TREE_LEAF]: 'pty-tree', [BOUND_LEAF]: 'pty-bound' }
        }
      },
      activeTabIdByWorktree: { [WORKTREE]: TAB }
    }

    const retired = retireTerminalSurfaceFromPersistence(session, {
      worktreeId: WORKTREE,
      parentTabId: TAB,
      leafId: TREE_LEAF,
      ptyId: 'pty-tree'
    })

    expect(retired.tabsByWorktree[WORKTREE]).toEqual([{ ...tab, ptyId: 'pty-bound' }])
    expect(retired.terminalLayoutsByTabId[TAB]).toMatchObject({
      root: { type: 'leaf', leafId: BOUND_LEAF },
      activeLeafId: BOUND_LEAF,
      ptyIdsByLeafId: { [BOUND_LEAF]: 'pty-bound' }
    })
  })
})
