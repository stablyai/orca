import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { connectedRuntimeStatus } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { AGENT_ACTIVITY_MARKS_METHOD } from '../../../../shared/rpc-contract/agent-activity/agent-activity-marks-params'
import { activityMarkSeedKey } from '../../../../shared/agent-status/activity-marks/activity-mark-seeds'
import { startActivityMarkHostSync } from './activity-mark-host-sync'
import {
  noteRemoteActivityMarksChanged,
  readHostActivityMarks,
  stopActivityMarkHostReads,
  toClientPaneKey
} from './activity-mark-host-reads'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))

afterEach(() => {
  stopActivityMarkHostReads()
  vi.useRealTimers()
})

const HOST_PANE = 'tab:22222222-2222-4222-8222-222222222222'

function setUpHost(host: string): string {
  const pane = toClientPaneKey(HOST_PANE)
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
    activityMarkSeeds: [activityMarkSeedKey('host', host)],
    acknowledgedAgentsByPaneKey: {},
    activityClearedAtByPaneKey: {},
    manuallyUnreadTurnsByPaneKey: {},
    agentStatusByPaneKey: acceptedAgentStatuses([[pane, status]]),
    removedRuntimeEnvironmentIds: new Set()
  })
  useAppStore.getState().setRuntimeEnvironmentStatus(host, connectedRuntimeStatus('runtime', 0))
  return pane
}

const snapshot = (clearedAt: number) => ({
  epoch: 'host',
  revision: clearedAt,
  reset: true,
  marks: { activityClearedAtByPaneKey: { [HOST_PANE]: clearedAt } }
})

/** Each host read waits on its own deferred answer, in call order. */
function deferredReads(): PromiseWithResolvers<unknown>[] {
  const answers: PromiseWithResolvers<unknown>[] = []
  rpc.mockReset()
  rpc.mockImplementation((_target, method: string) => {
    if (method !== AGENT_ACTIVITY_MARKS_METHOD) {
      return Promise.resolve({ epoch: 'host', revision: 0 })
    }
    const answer = Promise.withResolvers<unknown>()
    answers.push(answer)
    return answer.promise
  })
  return answers
}

const marksReads = (): number =>
  rpc.mock.calls.filter(([, method]) => method === AGENT_ACTIVITY_MARKS_METHOD).length

// A window remounted after a stop (error-boundary Retry) must not take the stopped session's late answer.
it('drops a read stopped in flight, and keeps the newer read started after it', async () => {
  vi.useFakeTimers()
  const host = 'activity-mark-stop-host'
  const pane = setUpHost(host)
  const answers = deferredReads()
  const stopSync = startActivityMarkHostSync(noteRemoteActivityMarksChanged)
  try {
    readHostActivityMarks(host)
    await vi.advanceTimersByTimeAsync(0)
    expect(marksReads()).toBe(1)

    stopActivityMarkHostReads()
    readHostActivityMarks(host)
    await vi.advanceTimersByTimeAsync(0)
    expect(marksReads()).toBe(2)

    // The stopped read settles late: nothing applies and nothing reads again for it.
    answers[0].resolve(snapshot(10))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(useAppStore.getState().activityClearedAtByPaneKey[pane]).toBeUndefined()
    expect(marksReads()).toBe(2)

    // The newer read is still the live one.
    answers[1].resolve(snapshot(20))
    await vi.advanceTimersByTimeAsync(0)
    expect(useAppStore.getState().activityClearedAtByPaneKey[pane]).toBe(20)
  } finally {
    stopSync()
  }
})

it('does not retry a read that failed after it was stopped', async () => {
  vi.useFakeTimers()
  const host = 'activity-mark-stop-retry-host'
  setUpHost(host)
  const answers = deferredReads()
  const stopSync = startActivityMarkHostSync(noteRemoteActivityMarksChanged)
  try {
    readHostActivityMarks(host)
    await vi.advanceTimersByTimeAsync(0)
    stopActivityMarkHostReads()
    answers[0].reject(new Error('offline'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(marksReads()).toBe(1)
  } finally {
    stopSync()
  }
})
