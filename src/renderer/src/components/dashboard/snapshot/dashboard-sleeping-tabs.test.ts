import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '@/store/record-transitions/keyed-record-transitions'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { createDashboardBoardProjection } from '../board/agent-board-projection'
import { EMPTY_DASHBOARD_FILTERS } from '../board/agent-board-filtering'
import { buildDashboardBucketCounts } from '../bucket-counts/build-dashboard-bucket-counts'
import { buildDashboardSnapshot } from './build-dashboard-snapshot'
import { createDashboardSnapshotReuse } from './dashboard-snapshot-reuse'
import { patchDashboardSnapshotFromAgentStatus } from '../../dashboard-popout/snapshot/dashboard-agent-status-patch'
import {
  admitDashboardSnapshot,
  isDashboardSnapshot
} from '../../../../../main/ipc/dashboard/dashboard-payload-validation'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'

const NOW = 1_700_000_000_000
const REPO_ID = 'repo-sleep-test'
const WT_AWAKE = `${REPO_ID}::/wt/awake`
const WT_SLEEPING = `${REPO_ID}::/wt/sleeping`
const TAB_AWAKE = 'tab-awake'
const TAB_SLEEPING = 'tab-sleeping'
const TAB_SLEEPING_ACKED = 'tab-sleeping-acked'
const TAB_IDLE = 'tab-idle'
const CHAT_SESSION_ID = 'session-chat-1'
const LEAF_AWAKE = '00000000-0000-4000-8000-000000000001'
const LEAF_SLEEPING = '00000000-0000-4000-8000-000000000002'
const LEAF_SLEEPING_ACKED = '00000000-0000-4000-8000-000000000003'
const LEAF_IDLE = '00000000-0000-4000-8000-000000000004'
const PANE_AWAKE = makePaneKey(TAB_AWAKE, LEAF_AWAKE)
const PANE_SLEEPING = makePaneKey(TAB_SLEEPING, LEAF_SLEEPING)
const PANE_SLEEPING_ACKED = makePaneKey(TAB_SLEEPING_ACKED, LEAF_SLEEPING_ACKED)
const PANE_IDLE = makePaneKey(TAB_IDLE, LEAF_IDLE)
const PANE_CHAT = chatPaneKey(CHAT_SESSION_ID)

const initialAppState = useAppStore.getState()

function makeRepo(): Repo {
  return {
    id: REPO_ID,
    path: '/repos/test',
    displayName: 'test-repo',
    badgeColor: '#888888',
    addedAt: 1
  }
}

function makeWorktree(id: string, displayName: string): Worktree {
  return {
    id,
    repoId: REPO_ID,
    path: `/wt/${displayName}`,
    head: 'abc123',
    branch: `refs/heads/${displayName}`,
    isBare: false,
    isMainWorktree: false,
    displayName,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: NOW
  }
}

function makeTerminalTab(id: string, worktreeId: string, ptyId: string | null): TerminalTab {
  return {
    id,
    ptyId,
    worktreeId,
    title: id,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

function makeEntry(
  paneKey: string,
  overrides: Partial<AgentStatusEntry> & Pick<AgentStatusEntry, 'tabId' | 'worktreeId' | 'state'>
): AgentStatusEntry {
  return {
    paneKey,
    agentType: 'claude',
    prompt: `task for ${paneKey}`,
    updatedAt: NOW - 1_000,
    stateStartedAt: NOW - 1_000,
    stateHistory: [{ state: overrides.state, prompt: '', startedAt: NOW - 1_000 }],
    ...overrides
  }
}

function seedStore(settingsOverrides?: {
  experimentalAgentDashboardShowIdle?: boolean
  experimentalAgentDashboardShowSleeping?: boolean
}): void {
  const repo = makeRepo()
  const wtAwake = makeWorktree(WT_AWAKE, 'awake-wt')
  const wtSleeping = makeWorktree(WT_SLEEPING, 'sleeping-wt')
  const tabAwake = makeTerminalTab(TAB_AWAKE, WT_AWAKE, 'pty-awake')
  const tabIdle = makeTerminalTab(TAB_IDLE, WT_AWAKE, 'pty-idle')
  const tabSleeping = makeTerminalTab(TAB_SLEEPING, WT_SLEEPING, null)
  const tabSleepingAcked = makeTerminalTab(TAB_SLEEPING_ACKED, WT_SLEEPING, null)

  useAppStore.setState((s) => ({
    repos: [repo],
    worktreesByRepo: { [REPO_ID]: [wtAwake, wtSleeping] },
    tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [
      [WT_AWAKE, [tabAwake, tabIdle]],
      [WT_SLEEPING, [tabSleeping, tabSleepingAcked]]
    ]),
    unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [
      [
        WT_AWAKE,
        [
          makeStructuredChatTab({
            id: 'ut-chat-1',
            entityId: CHAT_SESSION_ID,
            worktreeId: WT_AWAKE,
            groupId: 'grp-chat',
            label: 'Native chat'
          })
        ]
      ]
    ]),
    ptyIdsByTabId: replaceRecordEntries(s.ptyIdsByTabId, [
      [TAB_AWAKE, ['pty-awake']],
      [TAB_IDLE, ['pty-idle']],
      [TAB_SLEEPING, []],
      [TAB_SLEEPING_ACKED, []]
    ]),
    terminalLayoutsByTabId: {
      [TAB_AWAKE]: {
        root: { type: 'leaf', leafId: LEAF_AWAKE },
        activeLeafId: LEAF_AWAKE,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_AWAKE]: 'pty-awake' }
      },
      [TAB_IDLE]: {
        root: { type: 'leaf', leafId: LEAF_IDLE },
        activeLeafId: LEAF_IDLE,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_IDLE]: 'pty-idle' }
      },
      [TAB_SLEEPING]: {
        root: { type: 'leaf', leafId: LEAF_SLEEPING },
        activeLeafId: LEAF_SLEEPING,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_SLEEPING]: 'pty-sleeping-old' }
      },
      [TAB_SLEEPING_ACKED]: {
        root: { type: 'leaf', leafId: LEAF_SLEEPING_ACKED },
        activeLeafId: LEAF_SLEEPING_ACKED,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_SLEEPING_ACKED]: 'pty-sleeping-acked-old' }
      }
    },
    acknowledgedAgentsByPaneKey: {
      [PANE_SLEEPING_ACKED]: NOW
    },
    agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
      [
        PANE_AWAKE,
        makeEntry(PANE_AWAKE, {
          tabId: TAB_AWAKE,
          worktreeId: WT_AWAKE,
          state: 'done'
        })
      ],
      [
        PANE_SLEEPING,
        makeEntry(PANE_SLEEPING, {
          tabId: TAB_SLEEPING,
          worktreeId: WT_SLEEPING,
          state: 'done',
          paneSleep: { ptyId: 'pty-sleeping-old' }
        })
      ],
      [
        PANE_SLEEPING_ACKED,
        makeEntry(PANE_SLEEPING_ACKED, {
          tabId: TAB_SLEEPING_ACKED,
          worktreeId: WT_SLEEPING,
          state: 'done',
          paneSleep: { ptyId: 'pty-sleeping-acked-old' }
        })
      ],
      [
        PANE_IDLE,
        makeEntry(PANE_IDLE, {
          tabId: TAB_IDLE,
          worktreeId: WT_AWAKE,
          state: 'done',
          // Acknowledged awake done sits in idle alongside quiet 30m agents.
          stateStartedAt: NOW - 5_000
        })
      ],
      [
        PANE_CHAT,
        makeEntry(PANE_CHAT, {
          tabId: 'ut-chat-1',
          worktreeId: WT_AWAKE,
          state: 'done',
          terminalResumeEligible: false
        })
      ]
    ]),
    settings: {
      ...(s.settings ?? getDefaultSettings('/tmp')),
      experimentalAgentDashboardShowIdle:
        settingsOverrides?.experimentalAgentDashboardShowIdle ?? false,
      experimentalAgentDashboardShowSleeping:
        settingsOverrides?.experimentalAgentDashboardShowSleeping ?? false
    }
  }))

  // Mark PANE_IDLE acknowledged so it projects into the idle bucket.
  useAppStore.setState((s) => ({
    acknowledgedAgentsByPaneKey: {
      ...s.acknowledgedAgentsByPaneKey,
      [PANE_IDLE]: NOW
    }
  }))
}

function currentSnapshot() {
  return buildDashboardSnapshot(
    {
      ...useAppStore.getState(),
      chatNames: new Map()
    },
    NOW
  )
}

describe('Agent Dashboard sleeping tabs visibility', () => {
  beforeEach(() => {
    useAppStore.setState(initialAppState, true)
  })

  afterEach(() => {
    useAppStore.setState(initialAppState, true)
  })

  it('hides sleeping tabs by default while keeping live terminals and non-terminal chats visible', () => {
    seedStore()
    const snapshot = currentSnapshot()

    expect(snapshot.showSleeping).toBe(false)
    expect(snapshot.showIdle).toBe(false)
    expect(snapshot.cards.find((c) => c.paneKey === PANE_AWAKE)?.sleeping).toBeUndefined()
    expect(snapshot.cards.find((c) => c.paneKey === PANE_CHAT)?.sleeping).toBeUndefined()
    expect(snapshot.cards.find((c) => c.paneKey === PANE_SLEEPING)?.sleeping).toBe(true)
    expect(snapshot.cards.find((c) => c.paneKey === PANE_SLEEPING_ACKED)?.sleeping).toBe(true)

    const project = createDashboardBoardProjection()
    const projected = project(
      snapshot.cards,
      snapshot.showIdle === true,
      snapshot.showSleeping === true,
      '',
      EMPTY_DASHBOARD_FILTERS
    )

    expect(projected.lanes.done.paneKeys.sort()).toEqual([PANE_AWAKE, PANE_CHAT].sort())
    expect(projected.lanes.idle.paneKeys).toEqual([])
    expect(projected.visibleCards.map((c) => c.paneKey).sort()).toEqual(
      [PANE_AWAKE, PANE_CHAT].sort()
    )

    expect(buildDashboardBucketCounts(useAppStore.getState(), NOW)).toEqual({
      attention: 0,
      working: 0,
      done: 2,
      idle: 1
    })
  })

  it('toggles Show sleeping tabs independently from Show idle agents without waking terminals', () => {
    seedStore()
    const project = createDashboardBoardProjection()
    const ptyMapBefore = useAppStore.getState().ptyIdsByTabId

    // 1. Show sleeping ON, show idle OFF: sleeping Done card appears; idle cards stay hidden.
    useAppStore.setState((s) => ({
      settings: {
        ...s.settings!,
        experimentalAgentDashboardShowSleeping: true,
        experimentalAgentDashboardShowIdle: false
      }
    }))
    let snapshot = currentSnapshot()
    let projected = project(
      snapshot.cards,
      snapshot.showIdle === true,
      snapshot.showSleeping === true,
      '',
      EMPTY_DASHBOARD_FILTERS
    )
    expect(projected.lanes.done.paneKeys.sort()).toEqual(
      [PANE_AWAKE, PANE_CHAT, PANE_SLEEPING].sort()
    )
    expect(projected.lanes.idle.paneKeys).toEqual([])
    expect(buildDashboardBucketCounts(useAppStore.getState(), NOW)).toEqual({
      attention: 0,
      working: 0,
      done: 3,
      idle: 2
    })
    // Toggling visibility never wakes sleeping terminals.
    expect(useAppStore.getState().ptyIdsByTabId).toBe(ptyMapBefore)
    expect(useAppStore.getState().ptyIdsByTabId[TAB_SLEEPING]).toEqual([])
    expect(useAppStore.getState().agentStatusByPaneKey.get(PANE_SLEEPING)?.paneSleep).toEqual({
      ptyId: 'pty-sleeping-old'
    })

    // 2. Show sleeping OFF, show idle ON: awake idle appears; sleeping Done & sleeping idle stay hidden.
    useAppStore.setState((s) => ({
      settings: {
        ...s.settings!,
        experimentalAgentDashboardShowSleeping: false,
        experimentalAgentDashboardShowIdle: true
      }
    }))
    snapshot = currentSnapshot()
    projected = project(
      snapshot.cards,
      snapshot.showIdle === true,
      snapshot.showSleeping === true,
      '',
      EMPTY_DASHBOARD_FILTERS
    )
    expect(projected.lanes.done.paneKeys.sort()).toEqual([PANE_AWAKE, PANE_CHAT].sort())
    expect(projected.lanes.idle.paneKeys).toEqual([PANE_IDLE])
    expect(buildDashboardBucketCounts(useAppStore.getState(), NOW)).toEqual({
      attention: 0,
      working: 0,
      done: 2,
      idle: 1
    })

    // 3. Both ON: all sleeping and idle cards appear in their respective columns.
    useAppStore.setState((s) => ({
      settings: {
        ...s.settings!,
        experimentalAgentDashboardShowSleeping: true,
        experimentalAgentDashboardShowIdle: true
      }
    }))
    snapshot = currentSnapshot()
    projected = project(
      snapshot.cards,
      snapshot.showIdle === true,
      snapshot.showSleeping === true,
      '',
      EMPTY_DASHBOARD_FILTERS
    )
    expect(projected.lanes.done.paneKeys.sort()).toEqual(
      [PANE_AWAKE, PANE_CHAT, PANE_SLEEPING].sort()
    )
    expect(projected.lanes.idle.paneKeys.sort()).toEqual([PANE_IDLE, PANE_SLEEPING_ACKED].sort())

    // 4. Both OFF again: sleeping cards disappear cleanly.
    useAppStore.setState((s) => ({
      settings: {
        ...s.settings!,
        experimentalAgentDashboardShowSleeping: false,
        experimentalAgentDashboardShowIdle: false
      }
    }))
    snapshot = currentSnapshot()
    projected = project(
      snapshot.cards,
      snapshot.showIdle === true,
      snapshot.showSleeping === true,
      '',
      EMPTY_DASHBOARD_FILTERS
    )
    expect(projected.lanes.done.paneKeys.sort()).toEqual([PANE_AWAKE, PANE_CHAT].sort())
    expect(projected.lanes.idle.paneKeys).toEqual([])
  })

  it('updates incremental snapshot reuse, projection counts, and pop-out patches on live sleep/wake transitions', () => {
    seedStore()
    const reuse = createDashboardSnapshotReuse()
    const project = createDashboardBoardProjection()

    const initial = buildDashboardSnapshot(
      { ...useAppStore.getState(), chatNames: new Map() },
      NOW,
      { reuse }
    )
    expect(isDashboardSnapshot(initial)).toBe(true)
    expect(admitDashboardSnapshot(initial)?.droppedCardCount).toBe(0)
    expect(admitDashboardSnapshot({ ...initial, showSleeping: 'invalid' })).toBeNull()
    expect(
      admitDashboardSnapshot({
        ...initial,
        cards: [{ ...initial.cards[0], sleeping: 'yes' }]
      })?.droppedCardCount
    ).toBe(1)

    // Transition PANE_AWAKE from awake -> sleeping (same receivedAt, matching settleTerminalPaneSleep).
    const awakeEntry = useAppStore.getState().agentStatusByPaneKey.get(PANE_AWAKE)!
    useAppStore.setState((s) => ({
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
        [PANE_AWAKE, { ...awakeEntry, paneSleep: { ptyId: 'pty-awake' } }]
      ])
    }))
    const afterSleep = buildDashboardSnapshot(
      { ...useAppStore.getState(), chatNames: new Map() },
      NOW,
      { reuse }
    )
    expect(afterSleep.cards.find((c) => c.paneKey === PANE_AWAKE)?.sleeping).toBe(true)
    expect(buildDashboardBucketCounts(useAppStore.getState(), NOW)).toEqual({
      attention: 0,
      working: 0,
      done: 1,
      idle: 1
    })
    const captured = useAppStore.getState().agentStatusByPaneKey.projection.capture()
    expect(captured.dashboardCounts({ includeSleeping: false })).toEqual({
      attention: 0,
      working: 0,
      done: 1,
      idle: 1
    })
    expect(captured.dashboardCounts({ includeSleeping: true })).toEqual({
      attention: 0,
      working: 0,
      done: 3,
      idle: 2
    })

    // Pop-out direct status patch also handles same-timestamp sleep and wake transitions.
    const sleepEvent: AgentStatusIpcPayload = {
      paneKey: PANE_AWAKE,
      worktreeId: WT_AWAKE,
      connectionId: null,
      state: 'done',
      prompt: awakeEntry.prompt,
      receivedAt: awakeEntry.updatedAt,
      stateStartedAt: awakeEntry.stateStartedAt,
      paneSleep: { ptyId: 'pty-awake' },
      isReplay: true
    }
    const patchedSlept = patchDashboardSnapshotFromAgentStatus(initial, sleepEvent)
    expect(patchedSlept.matched).toBe(true)
    const sleptCard = patchedSlept.snapshot.cards.find((c) => c.paneKey === PANE_AWAKE)!
    expect(sleptCard.sleeping).toBe(true)
    expect(sleptCard.ptyId).toBeNull()

    const projectedSlept = project(
      patchedSlept.snapshot.cards,
      false,
      false,
      '',
      EMPTY_DASHBOARD_FILTERS
    )
    expect(projectedSlept.lanes.done.paneKeys).toEqual([PANE_CHAT])

    const wakeEvent: AgentStatusIpcPayload = {
      ...sleepEvent,
      paneSleep: undefined
    }
    const patchedWoken = patchDashboardSnapshotFromAgentStatus(patchedSlept.snapshot, wakeEvent)
    expect(patchedWoken.matched).toBe(true)
    expect(
      patchedWoken.snapshot.cards.find((c) => c.paneKey === PANE_AWAKE)?.sleeping
    ).toBeUndefined()

    const projectedWoken = project(
      patchedWoken.snapshot.cards,
      false,
      false,
      '',
      EMPTY_DASHBOARD_FILTERS
    )
    expect(projectedWoken.lanes.done.paneKeys.sort()).toEqual([PANE_AWAKE, PANE_CHAT].sort())
  })
})
