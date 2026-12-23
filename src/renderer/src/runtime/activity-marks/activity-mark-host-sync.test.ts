import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { connectedRuntimeStatus } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import {
  applyActivityMarkPatch,
  type ActivityMarkPatch,
  type ActivityMarks
} from '../../../../shared/agent-status/activity-marks/activity-mark-patch'
import { startActivityMarkHostSync } from './activity-mark-host-sync'
import { activityMarkSeedKey } from '../../../../shared/agent-status/activity-marks/activity-mark-seeds'
import {
  noteRemoteActivityMarksChanged,
  readHostActivityMarks,
  toClientPaneKey
} from './activity-mark-host-reads'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))

afterEach(() => vi.useRealTimers())

it('keeps the newest local pane edit through a failed send and stale host snapshots', async () => {
  vi.useFakeTimers()
  const host = 'activity-mark-retry-host'
  const pane = toClientPaneKey('tab:11111111-1111-4111-8111-111111111111')
  const restoredChat = chatPaneKey('restored-chat')
  const status: AgentStatusEntry = {
    connectionId: host,
    state: 'working',
    prompt: 'working',
    agentType: 'claude',
    paneKey: pane,
    worktreeId: 'workspace',
    updatedAt: 1,
    stateStartedAt: 1,
    stateHistory: []
  }
  useAppStore.setState({
    persistedUIReady: true,
    // This device once sent the host its own marks, so the host's full read answers restored ones.
    activityMarkSeeds: [activityMarkSeedKey('host', host)],
    acknowledgedAgentsByPaneKey: {},
    activityClearedAtByPaneKey: { [pane]: 10, [restoredChat]: 15, 'other-host:leaf': 20 },
    manuallyUnreadTurnsByPaneKey: {},
    agentStatusByPaneKey: acceptedAgentStatuses([[pane, status]]),
    removedRuntimeEnvironmentIds: new Set(),
    unifiedTabsByWorktree: {
      workspace: [
        makeStructuredChatTab({
          id: 'restored-tab',
          entityId: 'restored-chat',
          worktreeId: 'workspace',
          executionHostId: toRuntimeExecutionHostId(host)
        })
      ]
    }
  })
  useAppStore.getState().setRuntimeEnvironmentStatus(host, connectedRuntimeStatus('runtime', 0))
  let marks: ActivityMarks = {
    acknowledgedAgentsByPaneKey: {},
    activityClearedAtByPaneKey: {},
    manuallyUnreadTurnsByPaneKey: {}
  }
  const failedSend = Promise.withResolvers<void>()
  let first = true
  rpc.mockImplementation(async (_target, method, params: { patch: ActivityMarkPatch }) => {
    if (method === 'agentActivity.mark') {
      if (first) {
        first = false
        await failedSend.promise
      }
      marks = applyActivityMarkPatch(marks, params.patch, Date.now()).marks
      return { epoch: 'host', revision: 1 }
    }
    return { epoch: 'host', revision: 1, reset: true, marks }
  })
  const stop = startActivityMarkHostSync(noteRemoteActivityMarksChanged)
  try {
    readHostActivityMarks(host)
    await vi.advanceTimersByTimeAsync(0)
    expect(useAppStore.getState().activityClearedAtByPaneKey).toEqual({ 'other-host:leaf': 20 })

    useAppStore.setState({ activityClearedAtByPaneKey: { [pane]: 30, 'other-host:leaf': 20 } })
    await vi.advanceTimersByTimeAsync(100)
    readHostActivityMarks(host)
    await vi.advanceTimersByTimeAsync(0)
    expect(useAppStore.getState().activityClearedAtByPaneKey[pane]).toBe(30)

    useAppStore.setState({ activityClearedAtByPaneKey: { [pane]: 40, 'other-host:leaf': 20 } })
    await vi.advanceTimersByTimeAsync(100)
    failedSend.reject(new Error('offline'))
    await vi.advanceTimersByTimeAsync(0)
    readHostActivityMarks(host)
    await vi.advanceTimersByTimeAsync(0)
    expect(useAppStore.getState().activityClearedAtByPaneKey[pane]).toBe(40)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(marks.activityClearedAtByPaneKey).toEqual({
      'tab:11111111-1111-4111-8111-111111111111': 40
    })
    expect(useAppStore.getState().activityClearedAtByPaneKey).toEqual({
      [pane]: 40,
      'other-host:leaf': 20
    })
  } finally {
    stop()
  }
})
