import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { createActivityEventBuildCache } from '../events/activity-event-build-cache'
import { buildActivityEvents } from '../events/activity-event-builder'
import { buildAgentPaneThreads } from '../threads/activity-thread-builder'
import { getActivityThreadInputs } from '../threads/activity-thread-projection'
import { activityEventsArgsFromStoreData } from '../threads/use-agent-pane-thread-store-data'
import { readActivityInboxAttention } from '../inbox/use-activity-inbox-dot'
import {
  clearActivityThread,
  isClearableActivityThread,
  planClearCompletedActivity
} from './activity-clear-completed'

const initialAppState = useAppStore.getState()
const BASE_NOW = 1_700_000_000_000

function paneKeyForTab(tabId: string): string {
  return makePaneKey(tabId, '00000000-0000-4000-8000-000000000001')
}

function makeTerminalTab(id: string, worktreeId: string, title: string): TerminalTab {
  return {
    id,
    ptyId: `pty-${id}`,
    worktreeId,
    title,
    customTitle: null,
    color: null,
    isPinned: false,
    sortOrder: 0,
    createdAt: BASE_NOW - 50_000
  }
}

function makeStatusEntry(
  paneKey: string,
  overrides: Partial<AgentStatusEntry> = {}
): AgentStatusEntry {
  return {
    state: 'working',
    prompt: `prompt for ${paneKey}`,
    updatedAt: BASE_NOW - 1_000,
    stateStartedAt: BASE_NOW - 2_000,
    agentType: 'claude',
    paneKey,
    terminalTitle: 'claude',
    stateHistory: [],
    ...overrides
  }
}

function seedBlockedAgent(worktreeId: string): string {
  const paneKey = paneKeyForTab('tab-orphan')
  useAppStore.setState({
    repos: [],
    worktreesByRepo: {},
    tabsByWorktree: { [worktreeId]: [makeTerminalTab('tab-orphan', worktreeId, 'claude')] },
    unifiedTabsByWorktree: {
      [worktreeId]: [
        makeUnifiedTab({
          id: 'ut-orphan',
          entityId: 'tab-orphan',
          worktreeId,
          groupId: 'g-orphan',
          label: 'claude'
        })
      ]
    },
    ptyIdsByTabId: { 'tab-orphan': ['pty-orphan'] },
    agentStatusByPaneKey: acceptedAgentStatuses([
      [
        paneKey,
        makeStatusEntry(paneKey, {
          tabId: 'tab-orphan',
          worktreeId,
          state: 'blocked',
          stateStartedAt: BASE_NOW - 1_000,
          stateObservedAt: BASE_NOW - 1_000
        })
      ]
    ])
  })
  return paneKey
}

function readThreads() {
  const inputs = getActivityThreadInputs('all')
  const args = activityEventsArgsFromStoreData(inputs.storeData, inputs.chatNames, Date.now())
  return buildAgentPaneThreads(buildActivityEvents(args, createActivityEventBuildCache()))
}

describe('clearing a chat whose workspace no longer exists', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_NOW)
    useAppStore.setState(initialAppState, true)
  })

  afterEach(() => {
    useAppStore.setState(initialAppState, true)
    vi.useRealTimers()
  })

  it('lets the user clear a waiting chat of a deleted workspace and drops it from the list', () => {
    const paneKey = seedBlockedAgent('repo-gone::/wt/deleted')
    const [thread] = readThreads()
    expect(thread.paneKey).toBe(paneKey)
    expect(thread.currentAgentState).toBe('blocked')
    expect(isClearableActivityThread(thread)).toBe(true)

    expect(clearActivityThread(thread)).toBe(true)
    vi.setSystemTime(BASE_NOW + 1_000)

    expect(readThreads()).toEqual([])
  })

  it('does not recreate a cleared orphan from the migration-blocked pane source', () => {
    const paneKey = seedBlockedAgent('repo-gone::/wt/deleted')
    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses([]),
      migrationUnsupportedByPtyId: {
        'pty-orphan': {
          ptyId: 'pty-orphan',
          paneKey,
          reason: 'legacy-numeric-pane-key',
          source: 'local',
          updatedAt: BASE_NOW - 1_000
        }
      }
    })
    const [thread] = readThreads()
    expect(thread.currentAgentState).toBe('blocked')
    expect(clearActivityThread(thread)).toBe(true)
    expect(readThreads()).toEqual([])
  })

  it('turns the rail dot off for a cleared orphan that is also migration-blocked', () => {
    const paneKey = seedBlockedAgent('repo-gone::/wt/deleted')
    useAppStore.setState({
      migrationUnsupportedByPtyId: {
        'pty-orphan': {
          ptyId: 'pty-orphan',
          paneKey,
          reason: 'legacy-numeric-pane-key',
          source: 'local',
          updatedAt: BASE_NOW - 1_000
        }
      }
    })

    for (const thread of readThreads()) {
      clearActivityThread(thread)
    }

    expect(readThreads()).toEqual([])
    expect(readActivityInboxAttention(useAppStore.getState())).toBe(false)
  })

  it('keeps a waiting floating-terminal agent out of the clearable set', () => {
    seedBlockedAgent(FLOATING_TERMINAL_WORKTREE_ID)
    const [thread] = readThreads()
    expect(thread.currentAgentState).toBe('blocked')
    expect(isClearableActivityThread(thread)).toBe(false)
  })

  it('stops lighting the Activity rail indicator once the only waiting orphan is cleared', () => {
    seedBlockedAgent('repo-gone::/wt/deleted')
    expect(readActivityInboxAttention(useAppStore.getState())).toBe(true)

    clearActivityThread(readThreads()[0])
    vi.setSystemTime(BASE_NOW + 1_000)

    expect(readActivityInboxAttention(useAppStore.getState())).toBe(false)
  })

  it('keeps the rail dot on for a listed ask that predates a cutoff in a live workspace', () => {
    const worktreeId = 'repo-live::/wt/live'
    const paneKey = seedBlockedAgent(worktreeId)
    useAppStore.setState({
      worktreesByRepo: { 'repo-live': [makeWorktree({ id: worktreeId, repoId: 'repo-live' })] },
      activityClearedAtByPaneKey: { [paneKey]: BASE_NOW }
    })

    expect(readThreads()[0].currentAgentState).toBe('blocked')
    expect(readActivityInboxAttention(useAppStore.getState())).toBe(true)
  })

  it('stamps a cutoff past history dated ahead of the renderer clock', () => {
    const paneKey = seedBlockedAgent('repo-gone::/wt/deleted')
    const aheadOfRenderer = BASE_NOW + 20_000
    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          paneKey,
          makeStatusEntry(paneKey, {
            tabId: 'tab-orphan',
            worktreeId: 'repo-gone::/wt/deleted',
            state: 'blocked',
            stateStartedAt: BASE_NOW - 1_000,
            stateObservedAt: BASE_NOW - 1_000,
            stateHistory: [
              {
                state: 'done',
                prompt: 'earlier turn',
                startedAt: aheadOfRenderer,
                observedAt: aheadOfRenderer
              }
            ]
          })
        ]
      ])
    })
    const [thread] = readThreads()
    const plan = planClearCompletedActivity([thread], useAppStore.getState(), BASE_NOW)
    expect(plan.cutoffPatch[paneKey]).toBeGreaterThanOrEqual(aheadOfRenderer)
  })
})
