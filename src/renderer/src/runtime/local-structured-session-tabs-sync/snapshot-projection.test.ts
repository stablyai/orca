import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  makeSnapshot,
  makeState,
  resetWebSessionTabsSyncTestState
} from '../web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import {
  localStructuredSessionEpochHistoryByWorktree,
  localStructuredSessionVersionByWorktree
} from './inventory-generation-fence'
import { applyLocalStructuredSessionTabSnapshots } from './snapshot-apply'

const WORKTREE_ID = 'repo-1::/tmp/wt-paired'
const OTHER_WORKTREE_ID = 'repo-1::/tmp/wt-other'
const SETUP_TAB_ID = '58745c26-3151-49eb-8100-7fbb1b898ad4'
const CHAT_SESSION_ID = 'chat-initial-1'
const CHAT_LOCAL_ID = `structured-agent-session-${CHAT_SESSION_ID}`

function reset(): void {
  resetWebSessionTabsSyncTestState()
  localStructuredSessionVersionByWorktree.clear()
  localStructuredSessionEpochHistoryByWorktree.clear()
}

function backgroundSetupState(overrides?: {
  activeWorktreeId?: string
  setupTabId?: string
  lastFocusedAt?: number
  isPinned?: boolean
  recentTabIds?: string[]
  extraTab?: Tab
}) {
  const setupId = overrides?.setupTabId ?? SETUP_TAB_ID
  const setupTab: Tab = {
    id: setupId,
    entityId: setupId,
    groupId: 'group-1',
    worktreeId: WORKTREE_ID,
    contentType: 'terminal',
    label: 'Terminal 1',
    customLabel: 'Setup',
    color: null,
    sortOrder: 0,
    createdAt: 1000,
    ...(overrides?.isPinned ? { isPinned: true } : {}),
    ...(overrides?.lastFocusedAt !== undefined ? { lastFocusedAt: overrides.lastFocusedAt } : {})
  }
  const tabs = overrides?.extraTab ? [setupTab, overrides.extraTab] : [setupTab]
  return makeState({
    activeWorktreeId: overrides?.activeWorktreeId ?? OTHER_WORKTREE_ID,
    activeTabId: 'other-active-tab',
    activeTabType: 'terminal',
    unifiedTabsByWorktree: { [WORKTREE_ID]: tabs },
    tabsByWorktree: {
      [WORKTREE_ID]: [
        {
          id: setupId,
          ptyId: 'pty-setup',
          worktreeId: WORKTREE_ID,
          title: 'Terminal 1',
          defaultTitle: 'Terminal 1',
          customTitle: 'Setup',
          color: null,
          sortOrder: 0,
          createdAt: 1000
        }
      ]
    },
    groupsByWorktree: {
      [WORKTREE_ID]: [
        {
          id: 'group-1',
          worktreeId: WORKTREE_ID,
          activeTabId: setupId,
          tabOrder: tabs.map((t) => t.id),
          recentTabIds: overrides?.recentTabIds ?? []
        }
      ]
    },
    activeGroupIdByWorktree: { [WORKTREE_ID]: 'group-1' },
    activeTabIdByWorktree: { [WORKTREE_ID]: setupId },
    activeTabTypeByWorktree: { [WORKTREE_ID]: 'terminal' }
  })
}

function initialChatSnapshot(replacesSetupTabId?: string): RuntimeMobileSessionTabsResult {
  const hostChatId = `agent-session:${CHAT_SESSION_ID}`
  return makeSnapshot(
    [
      {
        type: 'agent-session',
        id: hostChatId,
        sessionId: CHAT_SESSION_ID,
        agent: 'antigravity',
        title: 'Antigravity',
        isActive: true,
        ...(replacesSetupTabId ? { replacesSetupTabId } : {})
      }
    ],
    {
      worktree: WORKTREE_ID,
      publicationEpoch: 'structured:1',
      snapshotVersion: 1,
      activeGroupId: 'group-1',
      activeTabId: hostChatId,
      activeTabType: 'agent-session',
      tabGroups: [{ id: 'group-1', activeTabId: hostChatId, tabOrder: [hostChatId] }]
    }
  )
}

describe('initial paired-create chat over untouched Setup tab', () => {
  beforeEach(reset)
  afterEach(reset)

  it('activates the initial chat in a background workspace that only holds its untouched Setup tab', () => {
    const next = applyLocalStructuredSessionTabSnapshots(
      backgroundSetupState(),
      [initialChatSnapshot(SETUP_TAB_ID)],
      undefined,
      2000
    )
    expect(next.activeWorktreeId).toBe(OTHER_WORKTREE_ID)
    expect(next.activeTabId).toBe('other-active-tab')
    expect(next.groupsByWorktree[WORKTREE_ID]?.[0]?.activeTabId).toBe(CHAT_LOCAL_ID)
    expect(next.activeTabIdByWorktree[WORKTREE_ID]).toBe(CHAT_LOCAL_ID)
    expect(next.activeTabTypeByWorktree[WORKTREE_ID]).toBe('agent-session')
  })

  it('keeps the existing Setup tab active when the user is viewing it, focused it, or another tab differs', () => {
    const cases = [
      backgroundSetupState({ activeWorktreeId: WORKTREE_ID }),
      backgroundSetupState({ lastFocusedAt: 1500 }),
      backgroundSetupState({ recentTabIds: [SETUP_TAB_ID] }),
      backgroundSetupState({ isPinned: true }),
      backgroundSetupState({ setupTabId: 'different-terminal-tab' }),
      backgroundSetupState({
        extraTab: {
          id: 'extra-term',
          entityId: 'extra-term',
          groupId: 'group-1',
          worktreeId: WORKTREE_ID,
          contentType: 'terminal',
          label: 'Terminal 2',
          customLabel: null,
          color: null,
          sortOrder: 1,
          createdAt: 1100
        }
      })
    ]
    for (const initial of cases) {
      reset()
      const expectedTabId = initial.groupsByWorktree[WORKTREE_ID]?.[0]?.activeTabId
      const next = applyLocalStructuredSessionTabSnapshots(
        initial,
        [initialChatSnapshot(SETUP_TAB_ID)],
        undefined,
        2000
      )
      expect(next.groupsByWorktree[WORKTREE_ID]?.[0]?.activeTabId).toBe(expectedTabId)
      expect(next.activeTabTypeByWorktree[WORKTREE_ID]).toBe('terminal')
    }
  })
})
