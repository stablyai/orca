import { describe, expect, it } from 'vitest'
import { create } from 'zustand'
import type { AppState } from '../types'
import { createTerminalSlice } from '../terminals/create-terminal-slice'
import { createTabsSlice } from '../slices/tabs/create-tabs-slice'
import { createPaneForegroundAgentSlice } from '../slices/agent-status/pane-authority/pane-foreground-agent'
import { replaceTabBuckets } from '../record-transitions/keyed-record-transitions'
import {
  liveTabTitleStoreFor,
  readLiveRuntimePaneTitle,
  readLiveTabLabel,
  readLiveTerminalTabTitle
} from './live-tab-title-store'
import {
  paneForegroundAgentStoreFor,
  readLivePaneForegroundAgent
} from './pane-foreground-agent-store'
import {
  readKeyedTerminalInputAt,
  terminalInputActivityStoreFor
} from './terminal-input-activity-store'
import {
  chatWorkspaceByTabId,
  structuredChatWorkspacesBySessionId
} from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'

function createKeyedTestStore() {
  return create<AppState>()(
    (set, get, api) =>
      ({
        activeWorktreeId: 'wt-active',
        sortEpoch: 1,
        settings: null,
        agentStatusByPaneKey: new Map() as unknown as AppState['agentStatusByPaneKey'],
        ...createTerminalSlice(set, get, api),
        ...createTabsSlice(set, get, api),
        ...createPaneForegroundAgentSlice(set, get, api)
      }) as AppState
  )
}

function makeTerminalTab(
  id: string,
  worktreeId: string,
  title = '⠋ Claude Code — step 1'
): TerminalTab {
  return {
    id,
    ptyId: `pty-${id}`,
    worktreeId,
    title,
    customTitle: null,
    color: null,
    defaultTitle: 'Terminal 1',
    sortOrder: 0,
    createdAt: 1
  }
}

function makeUnifiedTerminalTab(
  id: string,
  worktreeId: string,
  label = '⠋ Claude Code — step 1'
): Tab {
  return {
    id: `ut-${id}`,
    entityId: id,
    groupId: `g-${worktreeId}`,
    worktreeId,
    contentType: 'terminal',
    label,
    customLabel: null,
    color: null,
    isPinned: false,
    isPreview: false,
    sortOrder: 0,
    createdAt: 1
  }
}

function makeUnifiedChatTab(id: string, worktreeId: string, label = 'Chat'): Tab {
  return {
    id,
    entityId: `sess-${id}`,
    groupId: `g-${worktreeId}`,
    worktreeId,
    contentType: 'agent-session',
    label,
    customLabel: null,
    color: null,
    isPinned: false,
    isPreview: false,
    sortOrder: 1,
    createdAt: 1
  }
}

function seedFleet(store: ReturnType<typeof createKeyedTestStore>, count: number) {
  const tabsByWorktree: Record<string, TerminalTab[]> = {}
  const unifiedTabsByWorktree: Record<string, Tab[]> = {}
  const runtimePaneTitlesByTabId: Record<string, Record<number, string>> = {}
  for (let i = 0; i < count; i += 1) {
    const wt = `wt-${i}`
    const tabId = `tab-${i}`
    const chatId = `chat-${i}`
    tabsByWorktree[wt] = [makeTerminalTab(tabId, wt, '⠋ Claude Code — step 1')]
    unifiedTabsByWorktree[wt] = [
      makeUnifiedTerminalTab(tabId, wt, '⠋ Claude Code — step 1'),
      makeUnifiedChatTab(chatId, wt, `Chat ${i}`)
    ]
    runtimePaneTitlesByTabId[tabId] = { 1: '⠋ Claude Code — step 1' }
  }
  store.setState({
    activeWorktreeId: 'wt-active',
    tabsByWorktree,
    unifiedTabsByWorktree,
    runtimePaneTitlesByTabId,
    sortEpoch: 10
  })
}

describe('keyed store subscriptions N/10N scaling', () => {
  it.each([20, 200])(
    'notifies only the target tab subscribers on terminal title writes at N=%i with 0 global broadcasts',
    (count) => {
      const store = createKeyedTestStore()
      seedFleet(store, count)
      const titles = liveTabTitleStoreFor(store)

      let globalStoreWakeups = 0
      const unsubGlobal = store.subscribe(() => {
        globalStoreWakeups += 1
      })

      let targetPaneWakeups = 0
      let targetTitleWakeups = 0
      let targetLabelWakeups = 0
      let otherTabWakeups = 0
      const unsubs: (() => void)[] = []
      for (let i = 0; i < count; i += 1) {
        const tabId = `tab-${i}`
        const unifiedId = `ut-${tabId}`
        if (i === 0) {
          unsubs.push(
            titles.paneTitles.subscribeKey(tabId, () => {
              targetPaneWakeups += 1
            })
          )
          unsubs.push(
            titles.terminalTitles.subscribeKey(tabId, () => {
              targetTitleWakeups += 1
            })
          )
          unsubs.push(
            titles.tabLabels.subscribeKey(unifiedId, () => {
              targetLabelWakeups += 1
            })
          )
        } else {
          unsubs.push(
            titles.paneTitles.subscribeKey(tabId, () => {
              otherTabWakeups += 1
            })
          )
          unsubs.push(
            titles.terminalTitles.subscribeKey(tabId, () => {
              otherTabWakeups += 1
            })
          )
          unsubs.push(
            titles.tabLabels.subscribeKey(unifiedId, () => {
              otherTabWakeups += 1
            })
          )
        }
      }

      const initialTabs = store.getState().tabsByWorktree
      const initialUnified = store.getState().unifiedTabsByWorktree
      const initialSortEpoch = store.getState().sortEpoch

      store.getState().setRuntimePaneTitle('tab-0', 1, '⠙ Claude Code — step 2', {
        alsoTabTitle: true
      })

      expect(globalStoreWakeups).toBe(0)
      expect(targetPaneWakeups).toBe(1)
      expect(targetTitleWakeups).toBe(1)
      expect(targetLabelWakeups).toBe(1)
      expect(otherTabWakeups).toBe(0)
      expect(store.getState().tabsByWorktree).toBe(initialTabs)
      expect(store.getState().unifiedTabsByWorktree).toBe(initialUnified)
      expect(store.getState().sortEpoch).toBe(initialSortEpoch)
      expect(
        readLiveRuntimePaneTitle(store.getState().runtimePaneTitlesByTabId, 'tab-0', 1, store)
      ).toBe('⠙ Claude Code — step 2')
      expect(readLiveTerminalTabTitle('tab-0', 'fallback', store)).toBe('⠙ Claude Code — step 2')
      expect(readLiveTabLabel('ut-tab-0', 'fallback', store)).toBe('⠙ Claude Code — step 2')

      // Control: a semantic classification transition (working -> idle) commits to Zustand and bumps sortEpoch.
      store.getState().setRuntimePaneTitle('tab-0', 1, '✳ Claude Code', { alsoTabTitle: true })
      expect(globalStoreWakeups).toBe(1)
      expect(store.getState().sortEpoch).toBe(initialSortEpoch + 1)
      expect(store.getState().runtimePaneTitlesByTabId['tab-0']).toEqual({ 1: '✳ Claude Code' })
      expect(store.getState().tabsByWorktree['wt-0']![0]!.title).toBe('✳ Claude Code')

      for (const unsub of unsubs) {
        unsub()
      }
      unsubGlobal()
      expect(titles.paneTitles.totalKeyListenerCount()).toBe(0)
      expect(titles.terminalTitles.totalKeyListenerCount()).toBe(0)
      expect(titles.tabLabels.totalKeyListenerCount()).toBe(0)
    }
  )

  it.each([20, 200])(
    'notifies only the target chat tab subscriber on setTabLabel at N=%i with 0 global broadcasts',
    (count) => {
      const store = createKeyedTestStore()
      seedFleet(store, count)
      const titles = liveTabTitleStoreFor(store)

      let globalStoreWakeups = 0
      const unsubGlobal = store.subscribe(() => {
        globalStoreWakeups += 1
      })

      let targetWakeups = 0
      let otherWakeups = 0
      const unsubs: (() => void)[] = []
      for (let i = 0; i < count; i += 1) {
        const chatId = `chat-${i}`
        unsubs.push(
          titles.tabLabels.subscribeKey(chatId, () => {
            if (i === 0) {
              targetWakeups += 1
            } else {
              otherWakeups += 1
            }
          })
        )
      }

      const initialUnified = store.getState().unifiedTabsByWorktree
      store.getState().setTabLabel('chat-0', 'Updated chat title')

      expect(globalStoreWakeups).toBe(0)
      expect(targetWakeups).toBe(1)
      expect(otherWakeups).toBe(0)
      expect(store.getState().unifiedTabsByWorktree).toBe(initialUnified)
      expect(readLiveTabLabel('chat-0', 'fallback', store)).toBe('Updated chat title')

      // No-op repeat notifies 0 listeners.
      store.getState().setTabLabel('chat-0', 'Updated chat title')
      expect(targetWakeups).toBe(1)

      for (const unsub of unsubs) {
        unsub()
      }
      unsubGlobal()
      expect(titles.tabLabels.totalKeyListenerCount()).toBe(0)
    }
  )

  it.each([20, 200])(
    'keeps recordTerminalInput and plain-shell setPaneForegroundAgent keyed with 0 global broadcasts at N=%i',
    (count) => {
      const store = createKeyedTestStore()
      seedFleet(store, count)
      const foregroundStore = paneForegroundAgentStoreFor(store)
      const inputStore = terminalInputActivityStoreFor(store)

      let globalStoreWakeups = 0
      const unsubGlobal = store.subscribe(() => {
        globalStoreWakeups += 1
      })

      let targetFgWakeups = 0
      let otherFgWakeups = 0
      const unsubs: (() => void)[] = []
      for (let i = 0; i < count; i += 1) {
        const paneKey = `tab-${i}:leaf-1`
        unsubs.push(
          foregroundStore.entries.subscribeKey(paneKey, () => {
            if (i === 0) {
              targetFgWakeups += 1
            } else {
              otherFgWakeups += 1
            }
          })
        )
      }

      store.getState().recordTerminalInput('tab-0:leaf-1', 1000)
      store.getState().recordTerminalInput('tab-0:leaf-1', 1200)
      store
        .getState()
        .setPaneForegroundAgent('tab-0:leaf-1', { agent: null, shellForeground: true })
      store
        .getState()
        .setPaneForegroundAgent('tab-0:leaf-1', { agent: null, shellForeground: false })

      expect(globalStoreWakeups).toBe(0)
      expect(targetFgWakeups).toBe(2)
      expect(otherFgWakeups).toBe(0)
      expect(
        readKeyedTerminalInputAt(
          store.getState().lastTerminalInputAtByPaneKey,
          'tab-0:leaf-1',
          store
        )
      ).toBe(1200)
      expect(
        readLivePaneForegroundAgent(
          store.getState().paneForegroundAgentByPaneKey,
          'tab-0:leaf-1',
          store
        )
      ).toEqual({ agent: null, shellForeground: false })

      // Control: a real agent appearance still broadcasts to Zustand.
      store.getState().setPaneForegroundAgent('tab-0:leaf-1', {
        agent: 'claude',
        agentEvidence: 'process-read',
        routingTrusted: true,
        shellForeground: false
      })
      expect(globalStoreWakeups).toBe(1)
      expect(store.getState().paneForegroundAgentByPaneKey['tab-0:leaf-1']?.agent).toBe('claude')

      // Routing-only reconfirmation churn stays keyed (0 global broadcasts).
      store.getState().setPaneForegroundAgent('tab-0:leaf-1', {
        agent: 'claude',
        agentEvidence: 'process-read',
        routingRevoked: true,
        routingConfirmationPending: true,
        shellForeground: false
      })
      expect(globalStoreWakeups).toBe(1)
      expect(
        readLivePaneForegroundAgent(
          store.getState().paneForegroundAgentByPaneKey,
          'tab-0:leaf-1',
          store
        )?.routingConfirmationPending
      ).toBe(true)

      for (const unsub of unsubs) {
        unsub()
      }
      unsubGlobal()
      expect(foregroundStore.entries.totalKeyListenerCount()).toBe(0)
      expect(inputStore.size).toBe(1)
    }
  )

  it('drops keyed overrides and listeners cleanly on tab removal across 20 create/remove cycles', () => {
    const store = createKeyedTestStore()
    const titles = liveTabTitleStoreFor(store)
    const inputStore = terminalInputActivityStoreFor(store)
    const foregroundStore = paneForegroundAgentStoreFor(store)

    for (let cycle = 0; cycle < 20; cycle += 1) {
      const tabId = `tab-cycle-${cycle}`
      const paneKey = `${tabId}:leaf-1`
      store.setState((s) => ({
        tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [
          ['wt-0', [makeTerminalTab(tabId, 'wt-0', '⠋ Claude Code — step 1')]]
        ]),
        unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [
          ['wt-0', [makeUnifiedTerminalTab(tabId, 'wt-0', '⠋ Claude Code — step 1')]]
        ]),
        runtimePaneTitlesByTabId: { [tabId]: { 1: '⠋ Claude Code — step 1' } }
      }))
      const unsub = titles.terminalTitles.subscribeKey(tabId, () => {})
      store
        .getState()
        .setRuntimePaneTitle(tabId, 1, '⠙ Claude Code — step 2', { alsoTabTitle: true })
      store.getState().recordTerminalInput(paneKey, 5000 + cycle)
      store.getState().setPaneForegroundAgent(paneKey, { agent: null, shellForeground: true })
      unsub()

      store.setState((s) => ({
        tabsByWorktree: replaceTabBuckets<TerminalTab>(s.tabsByWorktree, [['wt-0', []]]),
        unifiedTabsByWorktree: replaceTabBuckets<Tab>(s.unifiedTabsByWorktree, [['wt-0', []]]),
        runtimePaneTitlesByTabId: {}
      }))
    }

    expect(titles.paneTitles.size).toBe(0)
    expect(titles.terminalTitles.size).toBe(0)
    expect(titles.tabLabels.size).toBe(0)
    expect(titles.terminalTitles.totalKeyListenerCount()).toBe(0)
    expect(inputStore.size).toBe(0)
    expect(foregroundStore.entries.size).toBe(0)
    expect(foregroundStore.tabVersions.size).toBe(0)
  })

  it('preserves untouched live titles, labels, and input stamps across unannotated updates and clears stale overrides on matching commits', () => {
    const store = createKeyedTestStore()
    seedFleet(store, 3)

    // Display-only live overrides in workspace 0.
    store
      .getState()
      .setRuntimePaneTitle('tab-0', 1, '⠙ Claude Code — editing foo.ts', { alsoTabTitle: true })
    store.getState().setTabLabel('chat-0', 'Live Chat 0')
    store.getState().recordTerminalInput('tab-0:leaf-1', 9001)

    // Unannotated layout-frame clone changing only workspace 1 must keep workspace 0 live titles/labels.
    store.setState((s) => ({
      tabsByWorktree: {
        ...s.tabsByWorktree,
        'wt-1': [...(s.tabsByWorktree['wt-1'] ?? [])]
      },
      unifiedTabsByWorktree: {
        ...s.unifiedTabsByWorktree,
        'wt-1': [...(s.unifiedTabsByWorktree['wt-1'] ?? [])]
      }
    }))
    expect(readLiveTerminalTabTitle('tab-0', 'fallback', store)).toBe(
      '⠙ Claude Code — editing foo.ts'
    )
    expect(readLiveTabLabel('chat-0', 'fallback', store)).toBe('Live Chat 0')

    // Unannotated lastTerminalInputAtByPaneKey spread removing pane B must keep pane A input protection.
    store.setState((s) => {
      const next = { ...s.lastTerminalInputAtByPaneKey }
      delete next['tab-1:leaf-1']
      return { lastTerminalInputAtByPaneKey: next }
    })
    expect(
      readKeyedTerminalInputAt(store.getState().lastTerminalInputAtByPaneKey, 'tab-0:leaf-1', store)
    ).toBe(9001)

    // A Zustand-committed title matching baseline clears the stale live display-only override.
    store.getState().setRuntimePaneTitle('tab-0', 1, '⠋ Claude Code — step 1', {
      alsoTabTitle: true,
      syncRuntimeGraph: true
    })
    expect(
      readLiveTerminalTabTitle('tab-0', store.getState().tabsByWorktree['wt-0']![0]!.title, store)
    ).toBe('⠋ Claude Code — step 1')
    expect(
      readLiveTabLabel('ut-tab-0', store.getState().unifiedTabsByWorktree['wt-0']![0]!.label, store)
    ).toBe('⠋ Claude Code — step 1')

    // Repeated-tab batch [semantic C, pre-batch live B] commits final title B.
    store
      .getState()
      .setRuntimePaneTitle('tab-0', 1, '⠙ Claude Code — live B', { alsoTabTitle: true })
    store.getState().updateTabTitles([
      { tabId: 'tab-0', title: '✳ Claude Code' },
      { tabId: 'tab-0', title: '⠙ Claude Code — live B' }
    ])
    expect(
      readLiveTerminalTabTitle('tab-0', store.getState().tabsByWorktree['wt-0']![0]!.title, store)
    ).toBe('⠙ Claude Code — live B')

    // Worktree rename moving a tab across worktree keys preserves its live title and label overrides.
    store
      .getState()
      .setRuntimePaneTitle('tab-0', 1, '⠹ Claude Code — renamed wt', { alsoTabTitle: true })
    store.setState((s) => ({
      tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [
        ['wt-0', []],
        ['wt-renamed', s.tabsByWorktree['wt-0'] ?? []]
      ]),
      unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [
        ['wt-0', []],
        ['wt-renamed', s.unifiedTabsByWorktree['wt-0'] ?? []]
      ])
    }))
    expect(readLiveTerminalTabTitle('tab-0', 'fallback', store)).toBe('⠹ Claude Code — renamed wt')
    expect(readLiveTabLabel('ut-tab-0', 'fallback', store)).toBe('⠹ Claude Code — renamed wt')

    // Store-sync transitions emit source='store-sync' (never 'live') so dual subscribers do not double-publish.
    const sources: string[] = []
    const unsubAny = liveTabTitleStoreFor(store).subscribeAny((_ids, source) => {
      sources.push(source)
    })
    store
      .getState()
      .setRuntimePaneTitle('tab-0', 1, '⠸ Claude Code — live tick', { alsoTabTitle: true })
    store.getState().setRuntimePaneTitle('tab-0', 1, '✳ Claude Code', { alsoTabTitle: true })
    unsubAny()
    expect(sources).toEqual(['live', 'store-sync'])
  })

  it('reuses structured-chat-tab-index across non-chat bucket replacements without scanning all workspaces', () => {
    const buildMap = (count: number) => {
      const map: Record<string, Tab[]> = {}
      for (let i = 0; i < count; i += 1) {
        map[`wt-${i}`] = [
          makeUnifiedTerminalTab(`tab-${i}`, `wt-${i}`, 'Terminal 1'),
          makeUnifiedChatTab(`chat-${i}`, `wt-${i}`, `Chat ${i}`)
        ]
      }
      return map
    }

    const runScale = (count: number) => {
      const base = buildMap(count)
      expect(chatWorkspaceByTabId(base, 'chat-0')).toBe('wt-0')
      const beforeWorkspaces = structuredChatWorkspacesBySessionId(base, 'sess-chat-0')
      const updated = replaceTabBuckets(base, [
        [
          'wt-0',
          [
            makeUnifiedTerminalTab('tab-0', 'wt-0', 'Terminal updated'),
            makeUnifiedChatTab('chat-0', 'wt-0', 'Chat 0')
          ]
        ]
      ])
      const afterWorkspaces = structuredChatWorkspacesBySessionId(updated, 'sess-chat-0')
      // Exact array reference reuse proves the previous 1,900-workspace index was reused without rebuilding.
      expect(afterWorkspaces).toBe(beforeWorkspaces)
      expect(chatWorkspaceByTabId(updated, 'chat-0')).toBe('wt-0')

      // Control: adding a real chat tab still updates the index.
      const withNewChat = replaceTabBuckets(updated, [
        ['wt-0', [...updated['wt-0']!, makeUnifiedChatTab('chat-new', 'wt-0', 'New chat')]]
      ])
      expect(chatWorkspaceByTabId(withNewChat, 'chat-new')).toBe('wt-0')
      expect(structuredChatWorkspacesBySessionId(withNewChat, 'sess-chat-new')).toEqual(['wt-0'])
    }

    runScale(20)
    runScale(200)
  })
})
