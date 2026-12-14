import { describe, expect, it } from 'vitest'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  retireTerminalSurfaceFromPersistence,
  sanitizeWorkspaceSessionTerminalRetirements
} from './mobile-session-terminal-persistence-retirement'
import type { MembershipRewrites } from './workspace-session-membership-rewrites'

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

  it('keeps untouched sibling worktrees and undefined ptyIdsByLeafId unchanged when rebasing a repo patch', () => {
    const siblingWt = 'repo::/sibling'
    const siblingTabId = '44444444-4444-4444-8444-444444444444'
    const siblingLeafId = '55555555-5555-4555-8555-555555555555'
    const activeTab = {
      id: TAB,
      ptyId: null,
      worktreeId: WORKTREE,
      title: 'Terminal',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    const siblingTab = {
      ...activeTab,
      id: siblingTabId,
      worktreeId: siblingWt
    }
    const prior: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      terminalTopologyRevisionByRepoId: { repo: 1 },
      tabsByWorktree: { [WORKTREE]: [activeTab], [siblingWt]: [siblingTab] },
      terminalLayoutsByTabId: {
        [TAB]: {
          root: { type: 'leaf', leafId: TREE_LEAF },
          activeLeafId: TREE_LEAF,
          expandedLeafId: null
        },
        [siblingTabId]: {
          root: { type: 'leaf', leafId: siblingLeafId },
          activeLeafId: siblingLeafId,
          expandedLeafId: null
        }
      },
      activeTabIdByWorktree: { [WORKTREE]: TAB, [siblingWt]: siblingTabId }
    }
    const incoming: WorkspaceSessionState = {
      ...prior,
      terminalLayoutsByTabId: {
        ...prior.terminalLayoutsByTabId,
        [TAB]: {
          root: { type: 'leaf', leafId: TREE_LEAF },
          activeLeafId: TREE_LEAF,
          expandedLeafId: TREE_LEAF
        }
      }
    }
    const rewrites: MembershipRewrites = { worktreeIds: new Set(), tabIds: new Set(), whole: false }
    const result = sanitizeWorkspaceSessionTerminalRetirements(incoming, prior, rewrites)

    expect(result.tabsByWorktree[siblingWt]).toBe(prior.tabsByWorktree[siblingWt])
    expect(result.terminalLayoutsByTabId[siblingTabId]).toBe(
      prior.terminalLayoutsByTabId[siblingTabId]
    )
    expect(result.terminalLayoutsByTabId[TAB]?.ptyIdsByLeafId).toBeUndefined()
    expect(rewrites.worktreeIds.size).toBe(0)
    expect(rewrites.whole).toBe(false)
  })
})
