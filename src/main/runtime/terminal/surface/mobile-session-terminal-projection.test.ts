import { describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import { buildHeadlessMobileSessionTerminalTabs } from './mobile-session-terminal-projection'

const WORKTREE_ID = 'repo-ssh::/remote/wt-1'

function makeTab(id: string, sortOrder: number): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId: WORKTREE_ID,
    title: id,
    customTitle: null,
    color: null,
    sortOrder,
    createdAt: 1_700_000_000_000 + sortOrder
  }
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'buildHeadlessMobileSessionTerminalTabs local activeTabId fallback',
  () => {
    it('falls back to local activeTabId when a non-local partition omits activeTabIdByWorktree and nulls activeTabId', () => {
      const tabs = [makeTab('tab-1', 0), makeTab('tab-2', 1)]
      const nonLocalSession = {
        ...getDefaultWorkspaceSession(),
        activeTabId: null,
        activeTabIdByWorktree: {},
        tabsByWorktree: { [WORKTREE_ID]: tabs }
      }
      const localSession = {
        ...getDefaultWorkspaceSession(),
        activeTabId: 'tab-2'
      }

      const projected = buildHeadlessMobileSessionTerminalTabs(
        WORKTREE_ID,
        tabs,
        nonLocalSession,
        false,
        localSession
      )

      expect(projected.map((tab) => [tab.parentTabId, tab.isActive])).toEqual([
        ['tab-1', false],
        ['tab-2', true]
      ])
    })

    it('still prefers per-workspace activeTabIdByWorktree over local activeTabId', () => {
      const tabs = [makeTab('tab-1', 0), makeTab('tab-2', 1)]
      const nonLocalSession = {
        ...getDefaultWorkspaceSession(),
        activeTabId: null,
        activeTabIdByWorktree: { [WORKTREE_ID]: 'tab-1' },
        tabsByWorktree: { [WORKTREE_ID]: tabs }
      }
      const localSession = {
        ...getDefaultWorkspaceSession(),
        activeTabId: 'tab-2'
      }

      const projected = buildHeadlessMobileSessionTerminalTabs(
        WORKTREE_ID,
        tabs,
        nonLocalSession,
        false,
        localSession
      )

      expect(projected.map((tab) => [tab.parentTabId, tab.isActive])).toEqual([
        ['tab-1', true],
        ['tab-2', false]
      ])
    })
  }
)
