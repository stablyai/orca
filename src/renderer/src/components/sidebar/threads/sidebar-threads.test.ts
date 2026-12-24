// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { normalizeAgentStatusEvent } from '@/hooks/ipc-events/agent-status/normalize-agent-status-event'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { createHookListenerState } from '../../../../../shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '../../../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import { pickParsedAgentStatusPayload } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  getActivityThreadInputs,
  readActivityThreadSnapshot
} from '../../activity/threads/activity-thread-projection'
import {
  BASE_NOW,
  makeRepo,
  makeTerminalTab,
  makeWorktree,
  paneKeyForTab
} from '../../activity/threads/activity-thread-projection.test-fixture'
import { sidebarThreads } from './sidebar-threads'
import { useThreadHistory } from './thread-history'
import { useFinishedRunsDone } from './use-finished-runs-done'
import { emitAutomationsChangedWindowEvent } from '@/components/automations/events/automations-changed-window-event'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-host-status-entry'

let ends: Record<string, Record<string, number>> = {}
let selected: string | undefined
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (target: { environmentId?: string }) => ({
    ends: ends[target.environmentId ?? 'local'] ?? {}
  })
}))

const initialAppState = useAppStore.getState()
const worktreeId = 'repo-1::/wt/1'
const left = paneKeyForTab('tab', 1)
const right = paneKeyForTab('tab', 2)
const isBot = () => false

beforeEach(() => {
  ends = {}
  selected = undefined
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  useAppStore.setState(initialAppState, true)
  useAppStore.setState({
    repos: [makeRepo('repo-1', 'Repo 1', LOCAL_EXECUTION_HOST_ID)],
    worktreesByRepo: {
      'repo-1': [makeWorktree(worktreeId, 'repo-1', 'main', { hostId: LOCAL_EXECUTION_HOST_ID })]
    },
    tabsByWorktree: {
      [worktreeId]: [
        makeTerminalTab('tab', worktreeId, 'Claude Code', {
          launchAgent: 'claude',
          quickCommandLabel: 'Continue Claude'
        })
      ]
    },
    unifiedTabsByWorktree: {
      [worktreeId]: [
        makeUnifiedTab({
          id: 'unified',
          entityId: 'tab',
          worktreeId,
          groupId: 'group',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          label: 'Claude Code'
        })
      ]
    },
    ptyIdsByTabId: { tab: ['pty'] },
    agentStatusByPaneKey: acceptedAgentStatuses(),
    refreshGitHubForWorktreeIfStale: () => {}
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(initialAppState, true)
  vi.useRealTimers()
})

/** Claude's real SessionStart hook, carried to the store as the host sends it. */
function start(paneKey: string, sessionId: string, source: string) {
  vi.advanceTimersByTime(1_000)
  const payload = { hook_event_name: 'SessionStart', session_id: sessionId, source }
  const hook = normalizeHookPayload(
    createHookListenerState(),
    'claude',
    { paneKey, env: 'production', payload },
    'production'
  )!
  const status = normalizeAgentStatusEvent({
    ...pickParsedAgentStatusPayload(hook.payload),
    paneKey,
    connectionId: null,
    receivedAt: Date.now(),
    stateStartedAt: BASE_NOW
  })!
  useAppStore.getState().setAgentStatus(
    paneKey,
    status,
    undefined,
    // The host keeps this clock across a resume; only the main agent's restarts.
    { updatedAt: Date.now(), stateStartedAt: BASE_NOW },
    { tabId: 'tab', worktreeId },
    { providerSession: hook.providerSession }
  )
}

// The tab's one session title always belongs to the focused pane.
function focus(sessionId: string, title: string) {
  useAppStore.setState(({ tabsByWorktree }) => ({
    tabsByWorktree: {
      [worktreeId]: tabsByWorktree[worktreeId]!.map((tab) => ({
        ...tab,
        aiVaultTitle: { agent: 'claude', sessionId, title, kind: 'fallback' }
      }))
    }
  }))
}

function showThreads(statuses: RuntimeStatuses = new Map()) {
  const hook = renderHook(() => {
    const inputs = getActivityThreadInputs('all')
    const { allThreads, storeData } = readActivityThreadSnapshot('all', inputs)
    const live = sidebarThreads({ allThreads, storeData }, inputs.chatNames, 'New thread', isBot)
    const history = useThreadHistory(live, storeData, isBot, allThreads)
    useFinishedRunsDone(history, statuses, true, selected)
    return history
  })
  return {
    history: () => hook.result.current,
    after: (change: () => void) => {
      act(change)
      hook.rerender()
      const { threads, closed } = hook.result.current
      return {
        open: threads
          .map((row) => [row.paneKey, row.paneTitle, row.paneEntry?.state])
          .sort(([a], [b]) => String(a).localeCompare(String(b))),
        closed: closed.threads.map((row) => row.paneTitle)
      }
    }
  }
}

function report(state: 'working' | 'waiting' | 'done', pane = left) {
  vi.advanceTimersByTime(1_000)
  const now = Date.now()
  useAppStore
    .getState()
    .setAgentStatus(
      pane,
      { state, prompt: 'Run', agentType: 'claude' },
      undefined,
      { updatedAt: now, stateStartedAt: now, ...(state === 'working' && { turnStartedAt: now }) },
      { tabId: pane.split(':')[0], worktreeId },
      { providerSession: { key: 'session_id', id: pane } }
    )
}

function closeTab() {
  useAppStore.setState({ tabsByWorktree: { [worktreeId]: [] }, unifiedTabsByWorktree: {} })
  useAppStore.getState().removeAgentStatus(left)
}

/** Whether the run's thread is in the list or in Done, after `change` and any read it causes. */
async function placed(list: ReturnType<typeof showThreads>, change: () => unknown) {
  await act(async () => void (await change()))
  list.after(() => {})
  const { threads, doneThreads, closed } = list.history()
  const has = (rows: readonly { paneTitle: string }[]) =>
    rows.some((row) => row.paneTitle === 'Run')
  return [
    ...(has([...threads, ...closed.threads]) ? ['list'] : []),
    ...(has([...doneThreads, ...closed.doneThreads]) ? ['done'] : [])
  ].join()
}

function runEnded() {
  vi.advanceTimersByTime(1_000)
  ends = { local: { [left]: Date.now() } }
  emitAutomationsChangedWindowEvent({ reason: 'usage' })
}

it('moves a scheduled run that ended well to Done, until a person writes in it or reopens it', async () => {
  const list = showThreads()
  await placed(list, () => report('working'))
  expect(await placed(list, () => report('done'))).toBe('list')
  expect(await placed(list, runEnded)).toBe('done')
  expect(await placed(list, () => list.history().setDone(left, false))).toBe('list')
  expect(await placed(list, runEnded)).toBe('list')
  expect(await placed(list, () => list.history().setDone(left, true))).toBe('done')
  expect(await placed(list, () => report('working'))).toBe('list')
  expect(await placed(list, () => report('done'))).toBe('list')
})

it('leaves a person’s own later turn in the list, also in a window that opens after it', async () => {
  ends = { local: { [left]: Date.now() } }
  report('done')
  expect(await placed(showThreads(), () => {})).toBe('list')
})

it('keeps a run that waits for the person in the list', async () => {
  const list = showThreads()
  await placed(list, () => report('waiting'))
  expect(await placed(list, runEnded)).toBe('list')
})

it('moves a run whose tab was closed before its end was known', async () => {
  const list = showThreads()
  await placed(list, () => report('done'))
  expect(await placed(list, closeTab)).toBe('list')
  expect(await placed(list, runEnded)).toBe('done')
})

it('keeps the run a person looks at in the list until they leave it', async () => {
  selected = left
  const list = showThreads()
  await placed(list, () => report('done'))
  expect(await placed(list, runEnded)).toBe('list')
  expect(await placed(list, () => (selected = undefined))).toBe('done')
})

it('moves a run only on the computer that ran it, which names a paired pane its own way', async () => {
  const hostId = toRuntimeExecutionHostId('server')
  const tab = makeTerminalTab('web-terminal-tab', worktreeId, 'Run', { launchAgent: 'claude' })
  useAppStore.setState({
    repos: [makeRepo('repo-1', 'Repo 1', hostId)],
    worktreesByRepo: { 'repo-1': [makeWorktree(worktreeId, 'repo-1', 'main', { hostId })] },
    tabsByWorktree: { [worktreeId]: [tab] }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only that a status is there is read.
  const connected = new Map([['server', { status: {} }]]) as unknown as RuntimeStatuses
  report('done', `web-terminal-${left}`)
  ends = { local: { [left]: Date.now() } }
  expect(await placed(showThreads(connected), () => {})).toBe('list')
  cleanup()
  ends = { server: { [left]: Date.now() } }
  expect(await placed(showThreads(connected), () => {})).toBe('done')
})

it('keeps both resumed agents of a split tab open under their own names as focus moves', () => {
  const list = showThreads()
  list.after(() => {
    start(left, 'session-a', 'resume')
    start(right, 'session-b', 'resume')
    focus('session-a', 'fix login')
  })
  const both = {
    open: [
      [left, 'fix login', 'done'],
      [right, 'add search', 'done']
    ],
    closed: []
  }
  expect(list.after(() => focus('session-b', 'add search'))).toEqual(both)
  expect(list.after(() => focus('session-a', 'fix login'))).toEqual(both)
})

it.each(['startup', 'clear'])('keeps an agent with no turns (%s) on its launch row', (source) => {
  const list = showThreads()
  expect(
    list.after(() => {
      start(left, 'session-a', source)
      focus('session-a', 'fix login')
    })
  ).toEqual({ open: [['launch-tab', 'New thread', undefined]], closed: [] })
})

it('lists a deleted thread again once its session is resumed in the same pane', async () => {
  const list = showThreads()
  list.after(() => {
    start(left, 'session-a', 'resume')
    focus('session-a', 'fix login')
  })
  const record = list.history().records.get(left)!
  await act(() => list.history().replace(record, { ...record, deleted: true, title: '' }))
  expect(list.after(() => {}).open).toEqual([])
  expect(
    list.after(() => {
      useAppStore.getState().removeAgentStatus(left)
      start(left, 'session-a', 'resume')
    }).open
  ).toEqual([[left, 'fix login', 'done']])
})
