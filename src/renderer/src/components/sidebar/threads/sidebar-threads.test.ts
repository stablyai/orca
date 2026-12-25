// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { normalizeAgentStatusEvent } from '@/hooks/ipc-events/agent-status/normalize-agent-status-event'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { createHookListenerState } from '../../../../../shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '../../../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import {
  pickParsedAgentStatusPayload,
  type AgentStatusEntry
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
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
import { recordHostSessionTabIdMapping } from '@/runtime/web-session-tabs-sync/identity/tracking-mappings'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '@/runtime/native-chat/local-sessions/local-structured-session-owner'
import { provideServerLayoutApplyRoutes } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { createServerLayoutFrameTranslator } from '@/runtime/workspace-layout/server/server-layout-frame-ids'
import { createServerLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-stream-policy'
import { openWorkspaceLayoutFrameSync } from '@/runtime/workspace-layout/frames/workspace-layout-frame-sync'
import {
  loadMainLayoutModel,
  publishedLayoutsOf
} from '@/runtime/workspace-layout/testing/main-loaded-layout-frames.test-fixture'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import * as layoutOwner from '@/store/terminals/tabs/presentation/tab-change-through-layout-owner'
import {
  asLoaded,
  build,
  testContext
} from '#shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { saveWorkspaceLayout } from '#shared/workspace-layout/persistence/workspace-layout-save'
import type { AutomationRunMark } from '#shared/workspace-layout/tab-groups/tab-types'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import { prepareThreadClose } from './close-thread'
import { sidebarThreads } from './sidebar-threads'
import { useActiveThreadRecords } from './use-active-thread-records'
import { useThreadHistory } from './thread-history'

vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const initialAppState = useAppStore.getState()
const worktreeId = 'repo-1::/wt/1'
const left = paneKeyForTab('tab', 1)
const right = paneKeyForTab('tab', 2)
const isBot = () => false

beforeEach(() => {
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
  vi.restoreAllMocks()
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

function showThreads() {
  const hook = renderHook(() => {
    const inputs = getActivityThreadInputs('all')
    const { allThreads, storeData } = readActivityThreadSnapshot('all', inputs)
    const live = sidebarThreads({ allThreads, storeData }, inputs.chatNames, 'New thread', isBot)
    return useThreadHistory(live, storeData, isBot, allThreads)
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

it('moves a thread closed while unread to Done after a week, and back if its pane returns', () => {
  const day = 24 * 60 * 60 * 1000
  const list = showThreads()
  const finish = () =>
    useAppStore
      .getState()
      .setAgentStatus(
        left,
        { state: 'done', prompt: 'Fix login', agentType: 'claude' },
        undefined,
        { updatedAt: BASE_NOW, stateStartedAt: BASE_NOW },
        { tabId: 'tab', worktreeId },
        { providerSession: { key: 'session_id', id: 'session-a' } }
      )
  const { tabsByWorktree } = useAppStore.getState()
  const closeTab = () => {
    useAppStore.setState({ tabsByWorktree: { [worktreeId]: [] } })
    useAppStore.getState().removeAgentStatus(left)
  }
  const done = () => list.history().closed.doneThreads.map((row) => row.paneTitle)

  list.after(() => finish())
  expect(list.history().threads[0]?.unread).toBe(true)
  expect(list.after(closeTab)).toEqual({ open: [], closed: ['Fix login'] })
  list.after(() => vi.advanceTimersByTime(6 * day))
  expect(done()).toEqual([])
  expect(list.after(() => vi.advanceTimersByTime(day)).closed).toEqual([])
  expect(done()).toEqual(['Fix login'])

  const back = list.after(() => {
    useAppStore.setState({ tabsByWorktree })
    finish()
  })
  expect(back).toEqual({ open: [[left, 'Fix login', 'done']], closed: [] })
  expect(done()).toEqual([])
})

const pane = chatPaneKey('chat')
const original = 'agent-session:chat'
const reopened = 'agent-chat-tab-v1-00000000-0000-4000-8000-000000000000'

function showChatTab(id: string, executionHostId: ExecutionHostId) {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      [worktreeId]: [
        makeUnifiedTab({
          id,
          entityId: 'chat',
          contentType: 'agent-session',
          agentSessionAgent: 'claude',
          worktreeId,
          groupId: 'group',
          executionHostId,
          label: 'Fix login'
        })
      ]
    }
  })
}

/** Leaves a stop of `tabId` whose reply was lost. */
async function loseStopReply(list: ReturnType<typeof showThreads>, tabId: string) {
  const record = list.history().records.get(pane)!
  const pendingClose = { kind: 'chat', tabId } as const
  await act(() => list.history().replace(record, { ...record, pendingClose }))
  return pendingClose
}

it('drops an unconfirmed stop only when the host lists the chat under another tab', async () => {
  const map = (hostTabId: string) =>
    recordHostSessionTabIdMapping(
      { environmentId: LOCAL_STRUCTURED_SESSION_OWNER, worktreeId, tabId: 'chat-tab' },
      hostTabId
    )
  const list = showThreads()
  list.after(() => showChatTab('chat-tab', LOCAL_EXECUTION_HOST_ID))
  const pendingClose = await loseStopReply(list, original)
  const stop = () => list.history().records.get(pane)?.pendingClose

  list.after(() => {})
  expect(stop()).toEqual(pendingClose)
  list.after(() => map(original))
  expect(stop()).toEqual(pendingClose)

  act(() => map(reopened))
  expect(stop()).toBeUndefined()
  const thread = list.history().threads.find((row) => row.paneKey === pane)!
  const close = await prepareThreadClose(thread, list.history().records.get(pane)!)
  expect(close.pending).toEqual({ kind: 'chat', revision: undefined, tabId: reopened })
  map(original)
  expect(close.check).toThrow('Thread tab changed')
})

it('drops an unconfirmed stop when a server that draws the workspace lists another tab', async () => {
  const host = toRuntimeExecutionHostId('server')
  const canonical = 'structured-agent-session-chat'
  const translator = createServerLayoutFrameTranslator('server')
  const publish = (tabId: string | null) =>
    translator.translate({
      type: 'workspace',
      seq: 1,
      key: worktreeId,
      layout: {
        worktreeId,
        groups: [{ id: 'group', tabIds: tabId ? [tabId] : [] }],
        tabs: tabId
          ? [
              {
                id: tabId,
                kind: 'agent-session',
                entityId: 'chat',
                executionHostId: 'local',
                createdAt: BASE_NOW,
                customTitle: null,
                color: null,
                isPinned: false,
                isPreview: false
              }
            ]
          : [],
        editorFiles: [],
        browserTabs: []
      }
    })
  const stopRoutes = provideServerLayoutApplyRoutes('server', () =>
    createServerLayoutApplyRoute({
      environmentId: 'server',
      worktreeId,
      translator,
      redraw: () => {},
      capabilities: []
    })
  )
  try {
    useAppStore.setState({
      repos: [makeRepo('repo-1', 'Repo 1', host)],
      worktreesByRepo: { 'repo-1': [makeWorktree(worktreeId, 'repo-1', 'main', { hostId: host })] }
    })
    const threads = showThreads()
    const stop = () => threads.history().records.get(pane)?.pendingClose
    const draw = (listed: string | null, tabId: string) =>
      threads.after(() => {
        publish(listed)
        showChatTab(tabId, host)
      })

    draw(null, canonical)
    const first = await loseStopReply(threads, original)
    draw(null, canonical)
    expect(stop()).toEqual(first)
    draw(canonical, canonical)
    expect(stop()).toEqual(first)
    draw(reopened, reopened)
    expect(stop()).toBeUndefined()

    const second = await loseStopReply(threads, reopened)
    draw(reopened, reopened)
    expect(stop()).toEqual(second)
    draw(null, canonical)
    expect(stop()).toEqual(second)
    draw(canonical, canonical)
    expect(stop()).toBeUndefined()
  } finally {
    stopRoutes()
  }
})

const chatRun = chatPaneKey('run-chat')
const leaf = left.split(':')[1]!

/** One terminal or chat with the mark its host keeps on the tab. */
function openRun(automationRun: AutomationRunMark | undefined, hostId: ExecutionHostId = 'local') {
  const chat = automationRun?.pane === 'run-chat'
  const id = chat ? 'chat-tab' : 'tab'
  useAppStore.setState({
    repos: [makeRepo('repo-1', 'Repo 1', hostId)],
    worktreesByRepo: { 'repo-1': [makeWorktree(worktreeId, 'repo-1', 'main', { hostId })] },
    tabsByWorktree: chat ? {} : { [worktreeId]: [makeTerminalTab('tab', worktreeId, 'Run')] },
    unifiedTabsByWorktree: {
      [worktreeId]: [
        makeUnifiedTab({
          id,
          entityId: chat ? 'run-chat' : id,
          ...(chat && { contentType: 'agent-session', agentSessionAgent: 'claude' }),
          worktreeId,
          groupId: 'group',
          executionHostId: hostId,
          label: 'Run',
          automationRun
        })
      ]
    }
  })
}

function hostSays(automationRun: AutomationRunMark | undefined) {
  useAppStore.setState(({ unifiedTabsByWorktree }) => ({
    unifiedTabsByWorktree: {
      ...unifiedTabsByWorktree,
      [worktreeId]: unifiedTabsByWorktree[worktreeId]!.map((tab) => ({ ...tab, automationRun }))
    }
  }))
}

function report(state: AgentStatusEntry['state'], pane = left) {
  vi.advanceTimersByTime(1_000)
  const now = Date.now()
  const chat = pane === chatRun
  useAppStore
    .getState()
    .setAgentStatus(
      pane,
      { state, prompt: 'Run', agentType: 'claude' },
      undefined,
      { updatedAt: now, stateStartedAt: now, ...(state === 'working' && { turnStartedAt: now }) },
      { tabId: chat ? 'chat-tab' : 'tab', worktreeId },
      chat
        ? { terminalResumeEligible: false }
        : { providerSession: { key: 'session_id', id: 'session-a' } }
    )
}

/** Where the thread stands after `change`. */
function placed(list: ReturnType<typeof showThreads>, change: () => void) {
  list.after(change)
  // The list saves what it settled in an effect of that render.
  list.after(() => {})
  const { threads, doneThreads, closed } = list.history()
  const listed = threads.length + closed.threads.length
  const done = doneThreads.length + closed.doneThreads.length
  return [...Array(listed).fill('list'), ...Array(done).fill('done')].join()
}

const finish = (pane = left) => {
  report('done', pane)
  hostSays({ pane: pane === left ? leaf : 'run-chat', over: true })
}

it.each([
  ['terminal', leaf, left],
  ['chat', 'run-chat', chatRun]
])('moves a finished %s run to Done until a person writes in it', (_kind, mark, pane) => {
  openRun({ pane: mark })
  const list = showThreads()
  expect(placed(list, () => report('working', pane))).toBe('list')
  // Its agent waits for its workers.
  expect(placed(list, () => report('done', pane))).toBe('list')
  expect(placed(list, () => finish(pane))).toBe('done')
  // The new turn shows here before the host takes the mark away.
  expect(placed(list, () => report('working', pane))).toBe('list')
  expect(placed(list, () => hostSays(undefined))).toBe('list')
  expect(placed(list, () => report('done', pane))).toBe('list')
  expect(placed(list, () => vi.advanceTimersByTime(60 * 60 * 1000))).toBe('list')
})

it('keeps a finished run the person reopened by hand in the list and tells its host', async () => {
  const sent = vi.spyOn(layoutOwner, 'sendTabChangeToLayoutOwner').mockReturnValue(true)
  openRun({ pane: leaf })
  const list = showThreads()
  expect(placed(list, finish)).toBe('done')
  expect(sent).not.toHaveBeenCalled()
  await act(() => list.history().setDone(left, false))
  expect(placed(list, () => {})).toBe('list')
  expect(sent.mock.lastCall?.[1]?.id).toBe('tab')
  expect(sent.mock.lastCall?.[2]('tab')).toEqual({
    type: 'setTabProps',
    tabId: 'tab',
    automationRun: null
  })
})

it('keeps a run whose stop could not be confirmed in the list', async () => {
  openRun({ pane: leaf })
  const list = showThreads()
  placed(list, () => report('working'))
  const record = list.history().records.get(left)!
  const pendingClose = { kind: 'terminal', handle: 'h', ptyId: 'pty', pane: left } as const
  await act(() => list.history().replace(record, { ...record, pendingClose }))
  expect(placed(list, finish)).toBe('list')
  expect(list.history().records.get(left)?.pendingClose).toEqual(pendingClose)
})

it.each([
  ['terminal', leaf, left],
  ['chat', 'run-chat', chatRun]
])('moves a %s run to Done once its host lists its tab no more', async (kind, mark, pane) => {
  const context = testContext()
  const opened = build(context, [
    kind === 'chat'
      ? { type: 'openAgentSessionTab', workspace: worktreeId, sessionId: mark, agent: 'claude' }
      : { type: 'createTerminalTab', workspace: worktreeId, tabId: 'tab', leafId: mark }
  ])
  const tabId = opened.results[0]!.tabId!
  const set = { type: 'setTabProps', workspace: worktreeId, tabId } as const
  const running = build(context, [{ ...set, automationRun: { pane: mark } }], opened.model).model
  const closed = build(
    context,
    [{ type: 'closeTabs', workspace: worktreeId, tabIds: [tabId] }],
    running
  ).model
  const reloaded = loadMainLayoutModel('local', saveWorkspaceLayout(asLoaded(closed)))
  // Main lists a chat's emptied workspace until it restarts.
  expect(Object.keys(publishedLayoutsOf(closed))).toEqual([worktreeId])
  expect(Object.keys(publishedLayoutsOf(reloaded))).toEqual(kind === 'chat' ? [] : [worktreeId])

  for (const after of [closed, reloaded]) {
    layoutApplyTestTransport.useMainModel(running)
    useAppStore.setState({ tabsByWorktree: {}, unifiedTabsByWorktree: { [worktreeId]: [] } })
    const frames = openWorkspaceLayoutFrameSync(useAppStore)
    const list = showThreads()
    await act(async () => frames.start())
    placed(list, () => report('working', pane))
    expect(list.history().records.get(pane)?.automationRun).toBe('running')
    frames.close()

    layoutApplyTestTransport.useMainModel(after)
    const gone = () => {
      useAppStore.setState({ tabsByWorktree: {}, unifiedTabsByWorktree: {} })
      useAppStore.getState().removeAgentStatus(pane)
    }
    expect(placed(list, gone)).toBe('list')
    const next = openWorkspaceLayoutFrameSync(useAppStore)
    await act(async () => next.start())
    expect(placed(list, () => {})).toBe('done')
    next.close()
    cleanup()
  }
})

it('keeps a finished run in Done when its terminal closes', () => {
  openRun({ pane: leaf })
  const list = showThreads()
  placed(list, finish)
  const close = () => {
    useAppStore.setState({ tabsByWorktree: {}, unifiedTabsByWorktree: {} })
    useAppStore.getState().removeAgentStatus(left)
  }
  expect(placed(list, close)).toBe('done')
})

it('leaves another pane of a run’s tab in the list', () => {
  openRun({ pane: right.split(':')[1]!, over: true })
  const list = showThreads()
  placed(list, () => report('working'))
  expect(placed(list, () => report('done'))).toBe('list')
})

it('shows a run of a paired computer as its host says, also where it connects later', () => {
  openRun({ pane: leaf }, toRuntimeExecutionHostId('server'))
  const first = showThreads()
  placed(first, () => report('working'))
  expect(placed(first, finish)).toBe('done')
  expect(placed(showThreads(), () => {})).toBe('done')
  placed(first, () => report('working'))
  placed(first, () => hostSays(undefined))
  expect(placed(first, () => report('done'))).toBe('list')
  expect(placed(showThreads(), () => {})).toBe('list')
})

it('keeps its rows when a tab elsewhere changes', () => {
  openRun({ pane: leaf, over: true })
  report('done')
  const read = () => readActivityThreadSnapshot('all', getActivityThreadInputs('all'))
  const { allThreads, storeData } = read()
  const { result, rerender } = renderHook(
    (store) => useActiveThreadRecords(allThreads, store, allThreads),
    { initialProps: storeData }
  )
  const { active } = result.current
  useAppStore.setState(({ unifiedTabsByWorktree }) => ({
    unifiedTabsByWorktree: {
      ...unifiedTabsByWorktree,
      other: [makeUnifiedTab({ id: 'other', worktreeId: 'other', groupId: 'group' })]
    }
  }))
  const { storeData: changed } = read()
  expect(changed.activityTabs).not.toBe(storeData.activityTabs)
  rerender(changed)
  expect(result.current.active).toBe(active)
})
