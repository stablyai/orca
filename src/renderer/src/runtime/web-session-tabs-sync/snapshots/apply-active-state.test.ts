import { afterEach, describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { recordWebSessionFocusIntent } from '../navigation/web-session-focus-intent'
import {
  ENV,
  LEAF_ID,
  NOW,
  SECOND_LEAF_ID,
  WT,
  makeSnapshot,
  makeState,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'
import { applyWebSessionTabsSnapshot } from './snapshot-api'

const HOME_SESSION_ID = 'bot-home-session-1'
const HOME_TAB_ID = `structured-agent-session-${HOME_SESSION_ID}`
const GROUP_ID = 'group-bot-home'

function makeAgentSessionTab(): Tab {
  return {
    id: HOME_TAB_ID,
    entityId: HOME_SESSION_ID,
    executionHostId: `runtime:${ENV}`,
    worktreeId: WT,
    groupId: GROUP_ID,
    contentType: 'agent-session',
    agentSessionAgent: 'claude',
    label: 'Home',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: NOW
  }
}

function makeTerminalRow(
  parentTabId: string,
  leafId: string,
  handle: string
): RuntimeMobileSessionTabsResult['tabs'][number] {
  return {
    type: 'terminal',
    id: `${parentTabId}::${leafId}`,
    parentTabId,
    leafId,
    title: 'Terminal',
    ptyId: `${WT}@@${parentTabId}`,
    status: 'ready',
    terminal: handle,
    parentLayout: {
      root: { type: 'leaf', leafId },
      activeLeafId: leafId,
      expandedLeafId: null,
      ptyIdsByLeafId: { [leafId]: `${WT}@@${parentTabId}` }
    },
    isActive: false
  }
}

function makeAgentSessionRow(): RuntimeMobileSessionTabsResult['tabs'][number] {
  return {
    type: 'agent-session',
    id: HOME_TAB_ID,
    sessionId: HOME_SESSION_ID,
    agent: 'claude',
    title: 'Home',
    isActive: true
  }
}

afterEach(() => {
  resetWebSessionTabsSyncTestState()
})

describe('applyActiveStateUpdates terminal focus intent over active bot chat', () => {
  it('switches activeTabId and activeTabIdByWorktree to a newly created terminal while a bot chat is active', () => {
    const oldTerminalId = toWebTerminalSurfaceTabId('old-term')
    const newTerminalId = toWebTerminalSurfaceTabId('new-term')
    const homeTab = makeAgentSessionTab()
    const oldTerminalUnifiedTab: Tab = {
      id: oldTerminalId,
      entityId: oldTerminalId,
      executionHostId: `runtime:${ENV}`,
      worktreeId: WT,
      groupId: GROUP_ID,
      contentType: 'terminal',
      label: 'Terminal 1',
      customLabel: null,
      color: null,
      sortOrder: 1,
      createdAt: NOW
    }
    const state = makeState({
      activeWorktreeId: WT,
      activeTabId: oldTerminalId,
      activeTabIdByWorktree: { [WT]: HOME_TAB_ID },
      activeTabType: 'agent-session',
      activeTabTypeByWorktree: { [WT]: 'agent-session' },
      activeGroupIdByWorktree: { [WT]: GROUP_ID },
      groupsByWorktree: {
        [WT]: [
          {
            id: GROUP_ID,
            worktreeId: WT,
            activeTabId: HOME_TAB_ID,
            tabOrder: [HOME_TAB_ID, oldTerminalId]
          }
        ]
      },
      unifiedTabsByWorktree: { [WT]: [homeTab, oldTerminalUnifiedTab] },
      tabsByWorktree: {
        [WT]: [
          {
            id: oldTerminalId,
            ptyId: null,
            worktreeId: WT,
            title: 'Terminal 1',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: NOW
          }
        ]
      }
    })

    recordWebSessionFocusIntent(
      { environmentId: ENV },
      WT,
      `new-term::${SECOND_LEAF_ID}`,
      SECOND_LEAF_ID
    )

    const snapshot = makeSnapshot(
      [
        makeAgentSessionRow(),
        makeTerminalRow('old-term', LEAF_ID, 'term_old'),
        makeTerminalRow('new-term', SECOND_LEAF_ID, 'term_new')
      ],
      {
        activeGroupId: GROUP_ID,
        activeTabId: HOME_TAB_ID,
        activeTabType: 'agent-session'
      }
    )

    const next = { ...state, ...applyWebSessionTabsSnapshot(state, snapshot, ENV, NOW + 100) }
    expect(next.groupsByWorktree[WT]?.[0]?.activeTabId).toBe(newTerminalId)
    expect(next.activeTabType).toBe('terminal')
    expect(next.activeTabTypeByWorktree[WT]).toBe('terminal')
    expect(next.activeTabIdByWorktree[WT]).toBe(newTerminalId)
    expect(next.activeTabId).toBe(newTerminalId)
  })

  it('keeps the active bot chat selected on a passive snapshot without focus intent', () => {
    const newTerminalId = toWebTerminalSurfaceTabId('bg-term')
    const homeTab = makeAgentSessionTab()
    const state = makeState({
      activeWorktreeId: WT,
      activeTabId: null,
      activeTabIdByWorktree: { [WT]: HOME_TAB_ID },
      activeTabType: 'agent-session',
      activeTabTypeByWorktree: { [WT]: 'agent-session' },
      activeGroupIdByWorktree: { [WT]: GROUP_ID },
      groupsByWorktree: {
        [WT]: [
          {
            id: GROUP_ID,
            worktreeId: WT,
            activeTabId: HOME_TAB_ID,
            tabOrder: [HOME_TAB_ID]
          }
        ]
      },
      unifiedTabsByWorktree: { [WT]: [homeTab] }
    })

    const snapshot = makeSnapshot(
      [makeAgentSessionRow(), makeTerminalRow('bg-term', LEAF_ID, 'term_bg')],
      {
        activeGroupId: GROUP_ID,
        activeTabId: HOME_TAB_ID,
        activeTabType: 'agent-session'
      }
    )

    const next = { ...state, ...applyWebSessionTabsSnapshot(state, snapshot, ENV, NOW + 100) }
    expect(next.groupsByWorktree[WT]?.[0]?.activeTabId).toBe(HOME_TAB_ID)
    expect(next.activeTabType).toBe('agent-session')
    expect(next.activeTabTypeByWorktree[WT]).toBe('agent-session')
    expect(next.activeTabIdByWorktree[WT]).toBe(HOME_TAB_ID)
    expect(next.unifiedTabsByWorktree[WT]?.some((tab) => tab.id === newTerminalId)).toBe(true)
  })
})
