import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { makeStructuredChatTab, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { createActivityEventBuildCache } from '../events/activity-event-build-cache'
import { buildActivityEvents, type BuildActivityEventsArgs } from '../events/activity-event-builder'
import { buildAgentPaneThreads } from './activity-thread-builder'
import {
  getActivityThreadInputs,
  readActivityThreadSnapshot,
  subscribeActivityThreads
} from './activity-thread-projection'
import { activityEventsArgsFromStoreData } from './use-agent-pane-thread-store-data'
import {
  BASE_NOW,
  makeRepo,
  makeStatusEntry,
  makeTerminalTab,
  makeWorktree,
  paneKeyForTab
} from './activity-thread-projection.test-fixture'

const initialAppState = useAppStore.getState()

describe('activity-thread-projection incremental equivalence', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_NOW)
    useAppStore.setState(initialAppState, true)
  })

  afterEach(() => {
    vi.advanceTimersByTime(2_000)
    useAppStore.setState(initialAppState, true)
    vi.useRealTimers()
  })

  it('preserves liveAgentByPaneKey status order on live -> not-live -> live timestamp ties', () => {
    const wtId = 'repo-1::/wt/1'
    const paneA = paneKeyForTab('tab-a', 1)
    const paneB = paneKeyForTab('tab-b', 2)
    useAppStore.setState({
      repos: [makeRepo('repo-1', 'Repo 1', LOCAL_EXECUTION_HOST_ID)],
      worktreesByRepo: {
        'repo-1': [makeWorktree(wtId, 'repo-1', 'main', { hostId: LOCAL_EXECUTION_HOST_ID })]
      },
      tabsByWorktree: {
        [wtId]: [makeTerminalTab('tab-a', wtId, 'A'), makeTerminalTab('tab-b', wtId, 'B')]
      },
      unifiedTabsByWorktree: {
        [wtId]: [
          makeUnifiedTab({
            id: 'ut-a',
            entityId: 'tab-a',
            worktreeId: wtId,
            groupId: 'g-1',
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            label: 'A'
          }),
          makeUnifiedTab({
            id: 'ut-b',
            entityId: 'tab-b',
            worktreeId: wtId,
            groupId: 'g-1',
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            label: 'B'
          })
        ]
      },
      ptyIdsByTabId: { 'tab-a': ['pty-a'], 'tab-b': ['pty-b'] },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          paneA,
          makeStatusEntry(paneA, {
            tabId: 'tab-a',
            worktreeId: wtId,
            state: 'working',
            workingMode: 'monitoring',
            stateStartedAt: BASE_NOW - 1_000,
            stateObservedAt: BASE_NOW - 1_000
          })
        ],
        [
          paneB,
          makeStatusEntry(paneB, {
            tabId: 'tab-b',
            worktreeId: wtId,
            state: 'working',
            workingMode: 'monitoring',
            stateStartedAt: BASE_NOW - 1_000,
            stateObservedAt: BASE_NOW - 1_000
          })
        ]
      ])
    })

    const cache = createActivityEventBuildCache()
    const readBuild = () => {
      const inputs = getActivityThreadInputs('all')
      const args = activityEventsArgsFromStoreData(inputs.storeData, inputs.chatNames, Date.now())
      return { inc: buildActivityEvents(args, cache), cold: buildActivityEvents(args) }
    }

    const step0 = readBuild()
    expect(Object.keys(step0.inc.liveAgentByPaneKey)).toEqual([paneA, paneB])

    // paneA transitions live -> not-live (done), then back to live (monitoring) with tied timestamp.
    useAppStore.setState((s) => ({
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
        [
          paneA,
          makeStatusEntry(paneA, {
            tabId: 'tab-a',
            worktreeId: wtId,
            state: 'done',
            stateStartedAt: BASE_NOW - 1_000,
            stateObservedAt: BASE_NOW - 1_000
          })
        ]
      ])
    }))
    const step1 = readBuild()
    expect(Object.keys(step1.inc.liveAgentByPaneKey)).toEqual([paneB])

    useAppStore.setState((s) => ({
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
        [
          paneA,
          makeStatusEntry(paneA, {
            tabId: 'tab-a',
            worktreeId: wtId,
            state: 'working',
            workingMode: 'monitoring',
            stateStartedAt: BASE_NOW - 1_000,
            stateObservedAt: BASE_NOW - 1_000
          })
        ]
      ])
    }))
    const step2 = readBuild()
    expect(Object.keys(step2.inc.liveAgentByPaneKey)).toEqual([paneA, paneB])
    expect(Object.keys(step2.inc.liveAgentByPaneKey)).toEqual(
      Object.keys(step2.cold.liveAgentByPaneKey)
    )
    expect(buildAgentPaneThreads(step2.inc).map((t) => t.paneKey)).toEqual([paneA, paneB])
  })

  it('matches full dedup and rowEntry.paneKey ownership on aliased status keys and chatNames updates', () => {
    const wtId = 'repo-1::/wt/1'
    const repo = makeRepo('repo-1', 'Repo 1', LOCAL_EXECUTION_HOST_ID)
    const worktree = makeWorktree(wtId, repo.id, 'main', { hostId: LOCAL_EXECUTION_HOST_ID })
    const tab1 = makeTerminalTab('tab-1', wtId, 'term')
    const chatTab = makeStructuredChatTab({
      id: 'chat-tab-1',
      entityId: 'session-1',
      worktreeId: wtId,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      label: 'Initial Chat'
    })
    const keyA = paneKeyForTab('tab-1', 1)
    const keyB = paneKeyForTab('tab-1', 2)
    const chatKey = chatPaneKey('session-1')
    const sharedEntry = makeStatusEntry(keyA, {
      tabId: 'tab-1',
      worktreeId: wtId,
      state: 'done',
      stateStartedAt: BASE_NOW - 2_000,
      stateObservedAt: BASE_NOW - 2_000
    })
    // Map key keyB carries an entry whose rowEntry.paneKey aliases keyA, triggering first-source dedup.
    const statuses = acceptedAgentStatuses([
      [keyA, sharedEntry],
      [keyB, { ...sharedEntry, prompt: 'duplicate-source' }],
      [chatKey, makeStatusEntry(chatKey, { worktreeId: wtId, structuredHostOwned: true })]
    ])
    const cache = createActivityEventBuildCache()
    const chatNamesV1: StructuredChatTabNames = new Map([
      [chatTab, { owner: LOCAL_EXECUTION_HOST_ID, sessionId: 'session-1', savedName: 'Saved V1' }]
    ])
    const chatNamesV2: StructuredChatTabNames = new Map([
      [chatTab, { owner: LOCAL_EXECUTION_HOST_ID, sessionId: 'session-1', savedName: 'Saved V2' }]
    ])
    const makeArgs = (chatNames: StructuredChatTabNames): BuildActivityEventsArgs => ({
      chatNames,
      agentStatusByPaneKey: statuses,
      tabsByWorktree: { [wtId]: [tab1] },
      unifiedTabsByWorktree: { [wtId]: [chatTab] },
      ptyIdsByTabId: { 'tab-1': ['pty-tab-1'] },
      worktreeMap: new Map([[wtId, worktree]]),
      repoMap: new Map([[repo.id, repo]]),
      repos: [repo],
      acknowledgedAgentsByPaneKey: {},
      now: BASE_NOW
    })

    const first = buildActivityEvents(makeArgs(chatNamesV1), cache)
    const coldFirst = buildActivityEvents(makeArgs(chatNamesV1))
    expect(first).toEqual(coldFirst)
    expect(first.paneEntryByPaneKey[keyA]?.prompt).toBe(sharedEntry.prompt)
    expect(first.paneEntryByPaneKey[keyB]).toBeUndefined()
    expect(first.events.find((e) => e.entry.paneKey === chatKey)?.tab.title).toBe('Saved V1')

    const second = buildActivityEvents(makeArgs(chatNamesV2), cache)
    const coldSecond = buildActivityEvents(makeArgs(chatNamesV2))
    expect(second).toEqual(coldSecond)
    expect(second.events.find((e) => e.entry.paneKey === chatKey)?.tab.title).toBe('Saved V2')
  })

  it('does not notify activity subscribers or churn inputs on decorative title and unrelated store writes', () => {
    const wtId = 'repo-1::/wt/1'
    const paneKey = paneKeyForTab('tab-1', 1)
    useAppStore.setState({
      repos: [makeRepo('repo-1', 'Repo 1', LOCAL_EXECUTION_HOST_ID)],
      worktreesByRepo: {
        'repo-1': [makeWorktree(wtId, 'repo-1', 'main', { hostId: LOCAL_EXECUTION_HOST_ID })]
      },
      tabsByWorktree: { [wtId]: [makeTerminalTab('tab-1', wtId, '⠋ working')] },
      unifiedTabsByWorktree: {
        [wtId]: [
          makeUnifiedTab({
            id: 'ut-1',
            entityId: 'tab-1',
            worktreeId: wtId,
            groupId: 'g-1',
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            label: '⠋ working'
          })
        ]
      },
      ptyIdsByTabId: { 'tab-1': ['pty-tab-1'] },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [paneKey, makeStatusEntry(paneKey, { tabId: 'tab-1', worktreeId: wtId, state: 'working' })]
      ])
    })

    let allNotifications = 0
    let liveNotifications = 0
    const unsubAll = subscribeActivityThreads('all', () => {
      allNotifications += 1
    })
    const unsubLive = subscribeActivityThreads('live', () => {
      liveNotifications += 1
    })

    const beforeInputs = getActivityThreadInputs('all')
    expect(readActivityThreadSnapshot('all', beforeInputs).allThreads).toHaveLength(1)

    for (let i = 0; i < 5; i += 1) {
      useAppStore.setState((s) => ({
        runtimePaneTitlesByTabId: replaceRecordEntries<Record<number, string>>(
          s.runtimePaneTitlesByTabId,
          [['tab-1', { 1: `⠙ frame ${i}` }]]
        ),
        sortEpoch: s.sortEpoch + 1
      }))
    }
    expect(allNotifications).toBe(0)
    expect(liveNotifications).toBe(0)
    expect(getActivityThreadInputs('all')).toBe(beforeInputs)

    useAppStore.setState((s) => ({
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
        [
          paneKey,
          makeStatusEntry(paneKey, {
            tabId: 'tab-1',
            worktreeId: wtId,
            state: 'waiting',
            prompt: 'needs approval'
          })
        ]
      ])
    }))
    expect(allNotifications).toBe(1)
    expect(liveNotifications).toBe(1)
    const afterInputs = getActivityThreadInputs('all')
    expect(afterInputs).not.toBe(beforeInputs)
    expect(readActivityThreadSnapshot('all', afterInputs).allThreads[0].currentAgentState).toBe(
      'waiting'
    )

    unsubAll()
    unsubLive()
  })

  it('invalidates persistent ownerCache for untracked resolveWorktree, interrupted builds, and decay boundaries', () => {
    const cache = createActivityEventBuildCache()
    const wtId = 'repo-1::/wt/1'
    const repo = makeRepo('repo-1', 'Repo 1', LOCAL_EXECUTION_HOST_ID)
    const repoMap = new Map([[repo.id, repo]])
    const tab = makeTerminalTab('tab-1', wtId, 'claude')
    const paneKey = paneKeyForTab('tab-1', 1)
    const tabsByWorktree: Record<string, TerminalTab[]> = { [wtId]: [tab] }
    const statuses = acceptedAgentStatuses([
      [
        paneKey,
        makeStatusEntry(paneKey, {
          tabId: 'tab-1',
          worktreeId: wtId,
          state: 'working',
          updatedAt: BASE_NOW,
          stateStartedAt: BASE_NOW
        })
      ]
    ])

    let dynamicDisplayName = 'initial-name'
    let shouldThrow = false
    const untrackedResolver = (): Worktree => {
      if (shouldThrow) {
        throw new Error('simulated failure')
      }
      return makeWorktree(wtId, repo.id, dynamicDisplayName)
    }

    const makeArgs = (now: number): BuildActivityEventsArgs => ({
      chatNames: new Map(),
      agentStatusByPaneKey: statuses,
      tabsByWorktree,
      ptyIdsByTabId: { 'tab-1': ['pty-tab-1'] },
      worktreeMap: new Map(),
      repoMap,
      repos: [repo],
      resolveWorktree: untrackedResolver,
      acknowledgedAgentsByPaneKey: {},
      now
    })

    const first = buildActivityEvents(makeArgs(BASE_NOW), cache)
    expect(first.events[0].worktree.displayName).toBe('initial-name')

    dynamicDisplayName = 'updated-name'
    const second = buildActivityEvents(makeArgs(BASE_NOW), cache)
    expect(second.events[0].worktree.displayName).toBe('updated-name')
    expect(second).toEqual(buildActivityEvents(makeArgs(BASE_NOW)))

    shouldThrow = true
    expect(() => buildActivityEvents(makeArgs(BASE_NOW), cache)).toThrow('simulated failure')
    shouldThrow = false
    dynamicDisplayName = 'recovered-name'
    const recovered = buildActivityEvents(makeArgs(BASE_NOW), cache)
    expect(recovered.events[0].worktree.displayName).toBe('recovered-name')
    expect(recovered).toEqual(buildActivityEvents(makeArgs(BASE_NOW)))

    const exactDeadline = BASE_NOW + AGENT_STATUS_STALE_AFTER_MS
    const atDeadline = buildActivityEvents(makeArgs(exactDeadline), cache)
    expect(atDeadline.liveAgentByPaneKey[paneKey]?.state).toBe('working')
    expect(atDeadline).toEqual(buildActivityEvents(makeArgs(exactDeadline)))

    const pastDeadline = buildActivityEvents(makeArgs(exactDeadline + 1), cache)
    expect(pastDeadline.liveAgentByPaneKey[paneKey]?.state).toBe('unverifiable')
    expect(pastDeadline).toEqual(buildActivityEvents(makeArgs(exactDeadline + 1)))

    const rewound = buildActivityEvents(makeArgs(BASE_NOW + 10), cache)
    expect(rewound.liveAgentByPaneKey[paneKey]?.state).toBe('working')
    expect(rewound).toEqual(buildActivityEvents(makeArgs(BASE_NOW + 10)))
  })
})
