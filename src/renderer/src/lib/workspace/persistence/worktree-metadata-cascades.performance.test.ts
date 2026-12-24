// Guards #52360: metadata-only worktreesByRepo/agent-status ticks re-sorted the sidebar and reserialized every workspace session.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { createLiveAgentWorktreeIdsSelector } from '@/lib/workspace/activity/worktree-activity-state'
import { getWorktreeIdsWithStructuredChat } from '@/components/sidebar/worktree-list/listing/visible-worktree-activity-inputs'
import { createSessionWriteSubscriber } from './session-write-subscriber'
import {
  persistWorktreeSortOrderByHost,
  type PersistedSortOrderByHost
} from './worktree-sort-order-persistence'
import {
  collectDirtyMobileSessionWorkspaces,
  type MobileSessionPublicationSources
} from '@/runtime/sync-runtime-graph/mobile-session-dirty-workspaces'
import {
  excludeCrossPlacedEditorFiles,
  getOpenFileIndexes
} from '@/runtime/sync-runtime-graph/mobile-session-inputs'
import type { AppState } from '@/store/types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'

// Perf contract: live profile showed Set churn on agentStatusEpoch ticks and full 4,133-workspace
// session/mobile-graph/sort-order cascades on metadata-only worktreesByRepo updates.

const FLEET_SIZE = 500
const TARGET_INDEX = 7
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const NOW = 1_700_000_000_000
const SHARED_THEME = { mode: 'dark' as const, theme: { background: '#000', foreground: '#fff' } }
const EMPTY_DRAFTS = new Map<string, string>()
const EMPTY_AMBIGUOUS = new Set<string>()

function makePublicationSources(state: AppState): MobileSessionPublicationSources {
  return {
    state,
    publication: {
      browserTabsByWorktree: state.browserTabsByWorktree ?? {},
      openFileIndexes: excludeCrossPlacedEditorFiles(
        getOpenFileIndexes(state.openFiles),
        state.unifiedTabsByWorktree
      ),
      editorDraftVersionByFileId: EMPTY_DRAFTS,
      generatedTitlesEnabled: false,
      terminalTheme: SHARED_THEME
    },
    ambiguousTerminalTabIds: EMPTY_AMBIGUOUS
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('renderer activity Set reuse and worktreesByRepo cascade contracts', () => {
  it('reuses Set references on agentStatusEpoch and structuredChatSleptAtByPaneKey bumps with unchanged membership', () => {
    const selectLiveAgentIds = createLiveAgentWorktreeIdsSelector()
    const tabsByWorktree = {
      'repo::/a': [makeTab({ id: 'tab-a', worktreeId: 'repo::/a' })],
      'repo::/b': [makeTab({ id: 'tab-b', worktreeId: 'repo::/b' })]
    }
    const workingEntry = {
      paneKey: `tab-a:${LEAF_ID}`,
      worktreeId: 'repo::/a',
      tabId: 'tab-a',
      state: 'working' as const,
      prompt: 'step 1',
      stateStartedAt: NOW,
      updatedAt: NOW,
      stateHistory: []
    }
    const first = selectLiveAgentIds(
      {
        agentStatusEpoch: 1,
        agentStatusByPaneKey: acceptedAgentStatuses([[workingEntry.paneKey, workingEntry]])
      },
      tabsByWorktree,
      NOW + 100
    )
    const second = selectLiveAgentIds(
      {
        agentStatusEpoch: 2,
        agentStatusByPaneKey: acceptedAgentStatuses([
          [workingEntry.paneKey, { ...workingEntry, prompt: 'step 2', updatedAt: NOW + 100 }],
          [
            `tab-b:${LEAF_ID}`,
            { ...workingEntry, paneKey: `tab-b:${LEAF_ID}`, worktreeId: 'repo::/b', state: 'done' }
          ]
        ])
      },
      tabsByWorktree,
      NOW + 200
    )
    expect(second).toBe(first)

    const third = selectLiveAgentIds(
      {
        agentStatusEpoch: 3,
        agentStatusByPaneKey: acceptedAgentStatuses([
          [workingEntry.paneKey, workingEntry],
          [
            `tab-b:${LEAF_ID}`,
            { ...workingEntry, paneKey: `tab-b:${LEAF_ID}`, worktreeId: 'repo::/b' }
          ]
        ])
      },
      tabsByWorktree,
      NOW + 300
    )
    expect(third).not.toBe(first)
    expect([...third]).toEqual(['repo::/a', 'repo::/b'])

    const chatKey = chatPaneKey('session-1')
    const unified: Record<string, Tab[]> = {
      'repo::/a': [
        {
          id: 'chat-tab-1',
          entityId: 'session-1',
          groupId: 'g-1',
          worktreeId: 'repo::/a',
          contentType: 'agent-session',
          agentSessionAgent: 'codex',
          label: 'Chat 1',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    }
    const chatFirst = getWorktreeIdsWithStructuredChat(unified, { [chatKey]: null })
    const chatSecond = getWorktreeIdsWithStructuredChat(unified, {
      [chatKey]: null,
      [chatPaneKey('unrelated')]: 123
    })
    expect(chatSecond).toBe(chatFirst)
    const chatThird = getWorktreeIdsWithStructuredChat(unified, { [chatKey]: 999 })
    expect(chatThird).not.toBe(chatFirst)
    expect(chatThird.size).toBe(0)
  })

  it('skips session rebuild and mobile-dirty full scan on metadata-only worktreesByRepo updates, but fires on ownership changes', () => {
    vi.useFakeTimers()
    const worktrees = Array.from({ length: FLEET_SIZE }, (_, i) =>
      makeWorktree({
        id: `${TEST_REPO.id}::/wt-${i}`,
        repoId: TEST_REPO.id,
        path: `/wt-${i}`,
        branch: 'refs/heads/main',
        head: 'aaaa0000'
      })
    )
    const store = createTestStore()
    seedStore(store, {
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: worktrees },
      workspaceSessionReady: true,
      hydrationSucceeded: true
    })
    const persist = vi.fn()
    const unsubscribe = createSessionWriteSubscriber({ store, persist, debounceMs: 150 })

    try {
      vi.advanceTimersByTime(200)
      expect(persist).toHaveBeenCalledTimes(1)
      persist.mockClear()

      const beforeSources = makePublicationSources(store.getState())
      const updatedWorktrees = worktrees.map((wt, index) =>
        index === TARGET_INDEX
          ? { ...wt, head: 'bbbb1111', branch: 'refs/heads/feat', isDirty: true }
          : wt
      )
      store.setState({ worktreesByRepo: { [TEST_REPO.id]: updatedWorktrees } })
      vi.advanceTimersByTime(500)
      expect(persist).toHaveBeenCalledTimes(0)
      expect(
        collectDirtyMobileSessionWorkspaces(beforeSources, makePublicationSources(store.getState()))
      ).not.toBe('all')

      const afterMetadataSources = makePublicationSources(store.getState())
      store.setState({ repos: [{ ...TEST_REPO, displayName: 'Renamed Display Only' }] })
      vi.advanceTimersByTime(500)
      expect(persist).toHaveBeenCalledTimes(0)

      const hostChangedWorktrees = updatedWorktrees.map((wt, index) =>
        index === TARGET_INDEX ? { ...wt, hostId: 'runtime:env-2' as const } : wt
      )
      store.setState({ worktreesByRepo: { [TEST_REPO.id]: hostChangedWorktrees } })
      vi.advanceTimersByTime(200)
      expect(persist).toHaveBeenCalledTimes(1)
      expect(
        collectDirtyMobileSessionWorkspaces(
          afterMetadataSources,
          makePublicationSources(store.getState())
        )
      ).toBe('all')

      persist.mockClear()
      store.setState({
        worktreesByRepo: {
          [TEST_REPO.id]: [
            ...hostChangedWorktrees,
            makeWorktree({ id: `${TEST_REPO.id}::/wt-new`, repoId: TEST_REPO.id, path: '/wt-new' })
          ]
        }
      })
      vi.advanceTimersByTime(200)
      expect(persist).toHaveBeenCalledTimes(1)
    } finally {
      unsubscribe()
    }
  })

  it('skips no-op persistWorktreeSortOrderByHost calls for unchanged host order', () => {
    const persistSortOrder = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('window', { api: { worktrees: { persistSortOrder } } })
    const store = createTestStore()
    const wtA = makeWorktree({ id: `${TEST_REPO.id}::/a`, repoId: TEST_REPO.id, path: '/a' })
    const wtB = makeWorktree({ id: `${TEST_REPO.id}::/b`, repoId: TEST_REPO.id, path: '/b' })
    seedStore(store, { repos: [TEST_REPO], worktreesByRepo: { [TEST_REPO.id]: [wtA, wtB] } })
    const lastPersisted: PersistedSortOrderByHost = new Map()

    persistWorktreeSortOrderByHost(store.getState(), [wtA.id, wtB.id], lastPersisted)
    expect(persistSortOrder).toHaveBeenCalledTimes(1)

    persistWorktreeSortOrderByHost(store.getState(), [wtA.id, wtB.id], lastPersisted)
    expect(persistSortOrder).toHaveBeenCalledTimes(1)

    persistWorktreeSortOrderByHost(store.getState(), [wtB.id, wtA.id], lastPersisted)
    expect(persistSortOrder).toHaveBeenCalledTimes(2)

    // A host that leaves the list drops its cached order instead of accumulating per host.
    persistWorktreeSortOrderByHost(store.getState(), [], lastPersisted)
    expect(lastPersisted.size).toBe(0)
  })
})
