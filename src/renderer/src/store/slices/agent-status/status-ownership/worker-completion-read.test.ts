import { afterEach, beforeEach, expect, it } from 'vitest'
import { computeLapsedManualUnreadProtections } from '@/attention/agent-attention-acknowledgement'
import { countActivityUnread } from '@/components/activity/events/useActivityUnreadCount'
import {
  getActivityThreadInputs,
  readActivityThreadSnapshot
} from '@/components/activity/threads/activity-thread-projection'
import { seedPropertyStore } from '@/components/activity/threads/activity-thread-projection.test-fixture'
import { projectStatus } from '@/components/native-chat/session/status/structured-agent-session-status-projection'
import type { StructuredTab } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import { useAppStore } from '@/store'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/chat-pane-address'
import { acceptedAgentStatuses } from './accepted-agent-statuses'

const get = useAppStore.getState
const initial = get()
const worker = chatPaneKey('worker')
const dispatch = { taskId: 'task', dispatchId: 'dispatch', parentPaneKey: chatPaneKey('parent') }
const T = 1_700_000_000_000
let tab: StructuredTab

beforeEach(() => {
  const { folderWtId } = seedPropertyStore()
  tab = {
    ...makeStructuredChatTab({ id: 'tab', entityId: 'worker', worktreeId: folderWtId }),
    contentType: 'agent-session'
  }
  useAppStore.setState({
    agentStatusByPaneKey: acceptedAgentStatuses([]),
    unifiedTabsByWorktree: { [folderWtId]: [tab] },
    tabsByWorktree: {}
  })
  get().setRuntimeAgentOrchestrationByPaneKey({ [worker]: dispatch })
})
afterEach(() => useAppStore.setState(initial, true))

function publish(...updates: ['working' | 'idle' | 'attention', number, number?][]): void {
  get().transactAgentStatuses((tx) => {
    for (const [status, at, observed = at] of updates) {
      projectStatus(
        tx,
        tab,
        {
          sessionId: tab.entityId,
          workspaceId: tab.worktreeId,
          agent: 'codex',
          status,
          latestPrompt: 'task',
          updatedAt: T + observed,
          statusStartedAt: T + at,
          hostExecutionOwned: true
        },
        'live',
        null
      )
    }
  })
}

it('reads through an answered prompt even when idle returns to an earlier turn clock', () => {
  const parent = makeStructuredChatTab({
    id: 'parent-tab',
    entityId: 'parent',
    worktreeId: tab.worktreeId
  })
  useAppStore.setState({ unifiedTabsByWorktree: { [tab.worktreeId]: [parent, tab] } })
  publish(['working', -100])
  expect(get().agentStatusByPaneKey.get(worker)).toMatchObject({
    state: 'working',
    orchestration: dispatch
  })
  publish(['attention', 500])
  expect(countActivityUnread(get())).toBe(1)
  publish(['idle', 0, 1000])
  expect(get().agentStatusByPaneKey.get(worker)?.stateStartedAt).toBe(T)
  expect(get().acknowledgedAgentsByPaneKey[worker]).toBe(T + 500)
  useAppStore.setState({ unifiedTabsByWorktree: { [tab.worktreeId]: [tab] } })
  expect(countActivityUnread(get())).toBe(0)
  const { allThreads } = readActivityThreadSnapshot('all', getActivityThreadInputs('all'))
  expect(allThreads.find((thread) => thread.paneKey === worker)?.unread).toBe(false)
})

it('keeps a whole batched turn read through reopen, but preserves a manual unread until another settle', () => {
  publish(['working', 0], ['idle', 100], ['idle', 100, 101])
  expect(get().acknowledgedAgentsByPaneKey[worker]).toBe(T + 100)
  get().removeAgentStatus(worker)
  publish(['idle', 100])
  expect(countActivityUnread(get())).toBe(0)
  get().unacknowledgeAgents([worker])
  const lapsed = computeLapsedManualUnreadProtections(
    {
      liveTurns: get().agentStatusByPaneKey,
      manuallyUnreadTurnStartedAt: get().manuallyUnreadTurnsByPaneKey
    },
    new Set([dispatch.parentPaneKey])
  )
  expect(lapsed).toEqual([worker])
  get().clearManuallyUnreadTurns(lapsed)
  publish(['idle', 100, 102])
  expect(countActivityUnread(get())).toBe(1)
  publish(['working', 200], ['idle', 300])
  expect(get().acknowledgedAgentsByPaneKey[worker]).toBe(T + 300)
  expect(countActivityUnread(get())).toBe(0)
})

it('does not stamp a batch ending in an outstanding prompt', () => {
  const before = get().acknowledgedAgentsByPaneKey
  publish(['working', 0], ['idle', 100], ['attention', 200])
  expect(get().acknowledgedAgentsByPaneKey).toBe(before)
  expect(get().agentStatusByPaneKey.get(worker)?.state).toBe('blocked')
})

it('treats a follow-up as worker news only while the completed dispatch is still supplied', () => {
  get().setRuntimeAgentOrchestrationByPaneKey({
    [worker]: { ...dispatch, dispatchStatus: 'completed' }
  })
  publish(['working', 0], ['idle', 100])
  publish(['working', 600_000], ['idle', 600_100])
  expect(get().acknowledgedAgentsByPaneKey[worker]).toBe(T + 600_100)
  get().setRuntimeAgentOrchestrationByPaneKey({})
  publish(['working', 1_900_000], ['idle', 1_900_100])
  expect(countActivityUnread(get())).toBe(1)
})
