import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { selectVisibleAgentOrchestration } from '@/runtime/agent-orchestration/visible-agent-orchestration'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext,
  AgentStatusState
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  countActivityUnread,
  createActivityUnreadCountSelector
} from '../events/useActivityUnreadCount'
import {
  classifyChildAgents,
  namesOtherParent,
  type ChildAgentClassifiableThread
} from './activity-thread-child-agent'
import {
  BASE_NOW,
  makeRepo,
  makeStatusEntry,
  makeTerminalTab,
  makeWorktree,
  paneKeyForTab
} from './activity-thread-projection.test-fixture'

// The closed coordinator's pane and handle: never listed.
const GONE_PANE = paneKeyForTab('tab-gone', 99)
const GONE_HANDLE = 'h-gone'
const worker = (
  parent: Partial<AgentStatusOrchestrationContext> = { parentPaneKey: GONE_PANE }
): AgentStatusOrchestrationContext => ({ taskId: 't', dispatchId: 'd', ...parent })

function thread(
  paneKey: string,
  {
    state = 'done',
    live = null,
    orchestration,
    handle = `h-${paneKey}`,
    eventState = state,
    olderOrchestration
  }: {
    state?: AgentStatusState
    live?: ChildAgentClassifiableThread['currentAgentState']
    orchestration?: AgentStatusOrchestrationContext
    handle?: string
    eventState?: AgentStatusState
    olderOrchestration?: AgentStatusOrchestrationContext
  } = {}
): ChildAgentClassifiableThread {
  const entry = { state, orchestration, terminalHandle: handle }
  const latestEvent = { state: eventState, entry: { ...entry, state: eventState } }
  const older = olderOrchestration
    ? [{ entry: { orchestration: olderOrchestration, terminalHandle: handle } }]
    : []
  return {
    paneKey,
    currentAgentState: live,
    currentAgentEntry: live ? entry : null,
    paneEntry: entry,
    latestEvent,
    events: [latestEvent, ...older]
  }
}

describe('classifyChildAgents: a finished worker whose coordinator is gone', () => {
  it('folds a done worker naming a gone pane or handle, with no parent recorded', () => {
    const { hidden, parentPaneKeyByChild } = classifyChildAgents([
      thread('w-pane', { orchestration: worker() }),
      thread('w-handle', { orchestration: worker({ parentTerminalHandle: GONE_HANDLE }) })
    ])
    expect([...hidden].sort()).toEqual(['w-handle', 'w-pane'])
    expect(parentPaneKeyByChild.size).toBe(0)
  })

  it('keeps live, waiting, blocked, unverifiable and stale working orphans listed', () => {
    const { hidden } = classifyChildAgents([
      thread('working', { state: 'working', live: 'working', orchestration: worker() }),
      thread('waiting', { state: 'waiting', live: 'waiting', orchestration: worker() }),
      // A stale ask: its row's blocked outranks an older done event.
      thread('stale-blocked', { state: 'blocked', eventState: 'done', orchestration: worker() }),
      thread('stale-waiting', { state: 'waiting', orchestration: worker() }),
      thread('unverifiable', { live: 'unverifiable', orchestration: worker() }),
      thread('stale-working', { state: 'working', eventState: 'done', orchestration: worker() })
    ])
    expect(hidden.size).toBe(0)
  })

  it('keeps a row that names only a coordinator, itself, or a blank parent listed', () => {
    const { hidden } = classifyChildAgents([
      thread('coordinator-only', { orchestration: worker({ coordinatorHandle: 'h-root' }) }),
      thread('self-pane', { orchestration: worker({ parentPaneKey: 'self-pane' }) }),
      thread('self-handle', {
        handle: 'h-self',
        orchestration: worker({ parentTerminalHandle: 'h-self' })
      }),
      // Self evidence in either field outranks a distinct parent in the other.
      thread('self-and-gone', {
        orchestration: worker({ parentPaneKey: 'self-and-gone', parentTerminalHandle: GONE_HANDLE })
      }),
      thread('blank', { orchestration: worker({ parentPaneKey: '   ' }) })
    ])
    expect(hidden.size).toBe(0)
  })

  it('compares identifiers verbatim', () => {
    expect(namesOtherParent(worker({ parentPaneKey: ' P' }), 'P', undefined)).toBe(true)
  })

  it('keeps both panes of a closed two-pane cycle listed', () => {
    const { hidden } = classifyChildAgents([
      thread('a', { orchestration: worker({ parentPaneKey: 'b' }) }),
      thread('b', { orchestration: worker({ parentPaneKey: 'a' }) })
    ])
    expect(hidden.size).toBe(0)
  })

  it('keeps a reused pane listed when only an older event names the gone coordinator', () => {
    const { hidden } = classifyChildAgents([thread('reused', { olderOrchestration: worker() })])
    expect(hidden.size).toBe(0)
  })
})

describe('countActivityUnread: finished workers the list folds', () => {
  const initialAppState = useAppStore.getState()
  const wtId = 'repo-1::/wt/1'
  const historyAt = BASE_NOW - 20_000

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_NOW)
    useAppStore.setState(initialAppState, true)
  })

  afterEach(() => {
    useAppStore.setState(initialAppState, true)
    vi.useRealTimers()
  })

  const pane = (key: string) => paneKeyForTab(`tab-${key}`)

  type Row = { key: string } & Partial<AgentStatusEntry>

  /** Installs one owned tab per row; `read` rows are acknowledged and `cleared` rows cleared, now. */
  function install(
    rows: Row[],
    {
      runtime = {},
      read = [],
      cleared = []
    }: {
      runtime?: Record<string, AgentStatusOrchestrationContext>
      read?: string[]
      cleared?: string[]
    } = {}
  ) {
    const marks = (keys: string[]) => Object.fromEntries(keys.map((key) => [pane(key), BASE_NOW]))
    const tabId = (key: string) => `tab-${key}`
    useAppStore.setState({
      repos: [makeRepo('repo-1', 'Repo 1', LOCAL_EXECUTION_HOST_ID)],
      worktreesByRepo: {
        'repo-1': [makeWorktree(wtId, 'repo-1', 'main', { hostId: LOCAL_EXECUTION_HOST_ID })]
      },
      tabsByWorktree: {
        [wtId]: rows.map((row) => makeTerminalTab(tabId(row.key), wtId, row.key))
      },
      unifiedTabsByWorktree: {
        [wtId]: rows.map((row) =>
          makeUnifiedTab({
            id: `ut-${row.key}`,
            entityId: tabId(row.key),
            worktreeId: wtId,
            groupId: 'g-1',
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            label: row.key
          })
        )
      },
      ptyIdsByTabId: Object.fromEntries(rows.map((row) => [tabId(row.key), [`pty-${row.key}`]])),
      agentStatusByPaneKey: acceptedAgentStatuses(
        rows.map(({ key, ...overrides }) => {
          const paneKey = paneKeyForTab(tabId(key))
          return [
            paneKey,
            makeStatusEntry(paneKey, {
              state: 'done',
              tabId: tabId(key),
              worktreeId: wtId,
              stateHistory: [{ state: 'done', prompt: '', startedAt: historyAt }],
              ...overrides
            })
          ]
        })
      ),
      runtimeAgentOrchestrationByPaneKey: runtime,
      acknowledgedAgentsByPaneKey: marks(read),
      activityClearedAtByPaneKey: marks(cleared),
      migrationUnsupportedByPtyId: {}
    })
  }

  function count(): number {
    const state = useAppStore.getState()
    return countActivityUnread(
      { ...state, orchestrationByPaneKey: selectVisibleAgentOrchestration(state) },
      BASE_NOW
    )
  }

  // A listed done root with one older done turn: 2 unread, in every case.
  const root: Row = { key: 'root' }

  it('drops finished workers of a closed coordinator and keeps the root and live workers', () => {
    install([
      root,
      { key: 'w1', orchestration: worker() },
      { key: 'w2', orchestration: worker() },
      { key: 'w3', orchestration: worker({ parentTerminalHandle: GONE_HANDLE }) }
    ])
    const { projection } = useAppStore.getState().agentStatusByPaneKey
    expect(projection.rowWorktree(pane('root'))).toBe(wtId)
    expect(projection.rowWorktree(pane('w1'))).toBe(wtId)
    expect(count()).toBe(2)

    install([
      root,
      { key: 'w1', orchestration: worker() },
      {
        key: 'live',
        state: 'working',
        updatedAt: BASE_NOW,
        stateStartedAt: BASE_NOW - 10,
        orchestration: worker()
      }
    ])
    // The live worker's turn and its older done turn still count.
    expect(count()).toBe(4)
  })

  it('reads the visible orchestration: runtime-only and same-dispatch workers fold, another dispatch keeps its own', () => {
    install([root, { key: 'runtime-only' }], { runtime: { [pane('runtime-only')]: worker() } })
    expect(
      useAppStore.getState().agentStatusByPaneKey.get(pane('runtime-only'))?.orchestration
    ).toBeUndefined()
    expect(count()).toBe(2)

    install([root, { key: 'same', orchestration: { taskId: 't', dispatchId: 'd' } }], {
      runtime: { [pane('same')]: worker() }
    })
    expect(count()).toBe(2)

    install([root, { key: 'other', orchestration: { taskId: 't1', dispatchId: 'd1' } }], {
      runtime: { [pane('other')]: { taskId: 't2', dispatchId: 'd2', parentPaneKey: GONE_PANE } }
    })
    expect(count()).toBe(4)
  })

  it('skips both panes of a pane, handle-only or mixed two-pane cycle', () => {
    // The list keeps a cycle's panes listed; the badge undercounts them rather than ever sticking.
    install([
      root,
      { key: 'a', orchestration: worker({ parentPaneKey: pane('b') }) },
      { key: 'b', orchestration: worker({ parentPaneKey: pane('a') }) }
    ])
    expect(count()).toBe(2)

    install([
      root,
      { key: 'a', terminalHandle: 'hA', orchestration: worker({ parentTerminalHandle: 'hB' }) },
      { key: 'b', terminalHandle: 'hB', orchestration: worker({ parentTerminalHandle: 'hA' }) }
    ])
    expect([...useAppStore.getState().agentStatusByPaneKey.projection.handleKeys('hB')]).toEqual([
      pane('b')
    ])
    expect(count()).toBe(2)

    install([
      root,
      { key: 'a', terminalHandle: 'hA', orchestration: worker({ parentPaneKey: pane('b') }) },
      { key: 'b', orchestration: worker({ parentTerminalHandle: 'hA' }) }
    ])
    expect(count()).toBe(2)
  })

  it('never keeps a count the list cannot clear: a folded worker under a shared-handle parent', () => {
    // C (read root) and A share handle h; B names h and A names B, so the list folds A under B.
    install(
      [
        { key: 'c', terminalHandle: 'h' },
        { key: 'b', terminalHandle: 'hB', orchestration: worker({ parentTerminalHandle: 'h' }) },
        { key: 'a', terminalHandle: 'h', orchestration: worker({ parentPaneKey: pane('b') }) }
      ],
      { read: ['c', 'b'] }
    )
    expect([...useAppStore.getState().agentStatusByPaneKey.projection.handleKeys('h')]).toEqual([
      pane('c'),
      pane('a')
    ])
    expect(count()).toBe(0)
  })

  it('never keeps a count the list cannot clear: a cycle whose partner was cleared', () => {
    install(
      [
        { key: 'a', orchestration: worker({ parentPaneKey: pane('b') }) },
        { key: 'b', orchestration: worker({ parentPaneKey: pane('a') }) }
      ],
      { cleared: ['b'] }
    )
    expect(useAppStore.getState().agentStatusByPaneKey.projection.rowWorktree(pane('b'))).toBe(wtId)
    expect(count()).toBe(0)
  })

  it('counts only the older finished turn of a stale working worker', () => {
    const staleAt = BASE_NOW - AGENT_STATUS_STALE_AFTER_MS - 10_000
    install([
      root,
      {
        key: 'stale',
        state: 'working',
        updatedAt: staleAt,
        stateStartedAt: staleAt,
        stateHistory: [{ state: 'done', prompt: '', startedAt: staleAt - 1_000 }],
        orchestration: worker()
      }
    ])
    expect(count()).toBe(3)
  })

  it('recounts when only the visible orchestration changes, and not for unrelated writes', () => {
    install([root, { key: 'w' }])
    const select = createActivityUnreadCountSelector()
    expect(select(useAppStore.getState())).toBe(4)

    const before = useAppStore.getState()
    useAppStore.setState({ activeWorktreeId: wtId })
    expect(selectVisibleAgentOrchestration(useAppStore.getState())).toBe(
      selectVisibleAgentOrchestration(before)
    )
    expect(select(useAppStore.getState())).toBe(4)

    const epoch = useAppStore.getState().agentStatusEpoch
    useAppStore.setState({ runtimeAgentOrchestrationByPaneKey: { [pane('w')]: worker() } })
    expect(useAppStore.getState().agentStatusEpoch).toBe(epoch)
    expect(select(useAppStore.getState())).toBe(2)
  })
})
