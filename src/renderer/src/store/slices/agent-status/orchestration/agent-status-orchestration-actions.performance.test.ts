// #67602: a graph reply used to enumerate the whole app store even with no changed contexts.
import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  applyAgentOrchestrationDelta,
  encodeAgentOrchestrationDelta
} from '#shared/orchestration/agent-orchestration-publication-delta'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext
} from '#shared/agent-status/contracts/agent-status-types'
import {
  AcceptedAgentStatuses,
  acceptedAgentStatuses
} from '../status-ownership/accepted-agent-statuses'
import { createAgentStatusRuntime } from '../status-ownership/agent-status-runtime'
import { createAgentStatusOrchestrationActions } from './agent-status-orchestration-actions'

it('applies new and repeated orchestration replies without enumerating the root snapshot', () => {
  vi.useFakeTimers()
  try {
    const initial = useAppStore.getState()
    let scans = 0
    const state = new Proxy(initial, {
      ownKeys(target) {
        scans++
        return Reflect.ownKeys(target)
      }
    })
    const runtime = createAgentStatusRuntime(
      (patch) => {
        // The proxy wraps the current snapshot, so unwrap it for the store's identity check.
        useAppStore.setState(patch === state ? initial : patch)
      },
      () => state,
      () => initial
    )
    const actions = createAgentStatusOrchestrationActions(runtime)
    actions.setRuntimeAgentOrchestrationByPaneKey(initial.runtimeAgentOrchestrationByPaneKey)
    const context = { taskId: 'task', dispatchId: 'dispatch' }
    actions.setRuntimeAgentOrchestrationByPaneKey({ worker: context })
    expect(useAppStore.getState().runtimeAgentOrchestrationByPaneKey.worker).toEqual(context)
    expect(scans).toBe(0)
  } finally {
    useAppStore.setState(useAppStore.getInitialState(), true)
    vi.useRealTimers()
  }
})

it('reuses unchanged orchestration maps on repeated replies while enriching status rows', () => {
  vi.useFakeTimers()
  const entriesSpy = vi.spyOn(Object, 'entries')
  const keysSpy = vi.spyOn(Object, 'keys')
  try {
    const runtime = createAgentStatusRuntime(
      (patch) => useAppStore.setState(patch),
      () => useAppStore.getState(),
      () => useAppStore.getState()
    )
    const actions = createAgentStatusOrchestrationActions(runtime)
    const ctxA = { taskId: 'task-a', dispatchId: 'dispatch-a' }
    const ctxB = { taskId: 'task-b', dispatchId: 'dispatch-b' }
    const contexts = { 'worker-a:leaf': ctxA, 'worker-b:leaf': ctxB }
    actions.setRuntimeAgentOrchestrationByPaneKey(contexts)
    const held = useAppStore.getState().runtimeAgentOrchestrationByPaneKey
    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          'worker-a:leaf',
          {
            state: 'working',
            prompt: 'run',
            updatedAt: 1_000,
            stateStartedAt: 1_000,
            paneKey: 'worker-a:leaf',
            stateHistory: []
          }
        ]
      ])
    })
    entriesSpy.mockClear()
    keysSpy.mockClear()

    actions.setRuntimeAgentOrchestrationByPaneKey(held)

    expect(entriesSpy.mock.calls.filter(([arg]) => arg === held)).toHaveLength(0)
    expect(keysSpy.mock.calls.filter(([arg]) => arg === held)).toHaveLength(0)
    expect(useAppStore.getState().runtimeAgentOrchestrationByPaneKey).toBe(held)
    const enriched = useAppStore.getState().agentStatusByPaneKey.get('worker-a:leaf')
    expect(enriched?.orchestration).toEqual(ctxA)
  } finally {
    entriesSpy.mockRestore()
    keysSpy.mockRestore()
    useAppStore.setState(useAppStore.getInitialState(), true)
    vi.useRealTimers()
  }
})

// #104157: unchanged and delta orchestration replies must not rescan all status rows or contexts.
it('avoids full status scans on unchanged and delta orchestration replies at fleet scale', () => {
  vi.useFakeTimers()
  const entriesSpy = vi.spyOn(Object, 'entries')
  const objectKeysSpy = vi.spyOn(Object, 'keys')
  const statusKeysSpy = vi.spyOn(AcceptedAgentStatuses.prototype, 'keys')
  const statusGetSpy = vi.spyOn(AcceptedAgentStatuses.prototype, 'get')
  try {
    const runtime = createAgentStatusRuntime(
      (patch) => useAppStore.setState(patch),
      () => useAppStore.getState(),
      () => useAppStore.getState()
    )
    const actions = createAgentStatusOrchestrationActions(runtime)
    const count = 2_000
    const contexts: Record<string, AgentStatusOrchestrationContext> = {}
    const statusRows: [string, AgentStatusEntry][] = []
    for (let i = 0; i < count; i += 1) {
      const paneKey = `worker-${i}:leaf`
      contexts[paneKey] = {
        taskId: `task-${i}`,
        dispatchId: `dispatch-${i}`,
        dispatchStatus: 'dispatched'
      }
      statusRows.push([
        paneKey,
        {
          state: 'working',
          prompt: 'run',
          updatedAt: 1_000,
          stateStartedAt: 1_000,
          paneKey,
          stateHistory: []
        }
      ])
    }
    contexts['worker-new:leaf'] = {
      taskId: 'task-new',
      dispatchId: 'dispatch-new',
      dispatchStatus: 'dispatched'
    }
    useAppStore.setState({ agentStatusByPaneKey: acceptedAgentStatuses(statusRows) })
    actions.setRuntimeAgentOrchestrationByPaneKey(contexts)
    const held = useAppStore.getState().runtimeAgentOrchestrationByPaneKey

    // Unchanged reply with zero status changes must perform zero row lookups.
    statusKeysSpy.mockClear()
    statusGetSpy.mockClear()
    actions.setRuntimeAgentOrchestrationByPaneKey(held)
    expect(statusKeysSpy).not.toHaveBeenCalled()
    expect(statusGetSpy).not.toHaveBeenCalled()

    // A single new status row is enriched on unchanged reply without scanning all 2,000 rows.
    useAppStore.setState((s) => ({
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
        [
          'worker-new:leaf',
          {
            state: 'working',
            prompt: 'new',
            updatedAt: 2_000,
            stateStartedAt: 2_000,
            paneKey: 'worker-new:leaf',
            stateHistory: []
          }
        ]
      ])
    }))
    statusKeysSpy.mockClear()
    statusGetSpy.mockClear()
    actions.setRuntimeAgentOrchestrationByPaneKey(held)
    expect(statusKeysSpy).not.toHaveBeenCalled()
    expect(statusGetSpy.mock.calls.length).toBeLessThan(25)
    const enrichedNew = useAppStore.getState().agentStatusByPaneKey.get('worker-new:leaf')
    expect(enrichedNew?.orchestration).toEqual(contexts['worker-new:leaf'])

    // A 1-key delta updates only that worker without scanning contexts or status rows.
    const updated42: AgentStatusOrchestrationContext = {
      taskId: 'task-42',
      dispatchId: 'dispatch-42',
      dispatchStatus: 'completed'
    }
    const nextContexts = { ...held, 'worker-42:leaf': updated42 }
    const delta = encodeAgentOrchestrationDelta(1, held, 2, nextContexts)!
    const patched = applyAgentOrchestrationDelta(held, 1, delta)!
    entriesSpy.mockClear()
    objectKeysSpy.mockClear()
    statusKeysSpy.mockClear()
    statusGetSpy.mockClear()
    actions.setRuntimeAgentOrchestrationByPaneKey(patched.contexts, LOCAL_EXECUTION_HOST_ID, {
      base: held,
      changedKeys: patched.changedKeys
    })
    expect(entriesSpy.mock.calls.filter(([arg]) => arg === patched.contexts)).toHaveLength(0)
    expect(objectKeysSpy.mock.calls.filter(([arg]) => arg === patched.contexts)).toHaveLength(0)
    expect(statusKeysSpy).not.toHaveBeenCalled()
    expect(statusGetSpy.mock.calls.length).toBeLessThan(25)
    expect(useAppStore.getState().runtimeAgentOrchestrationByPaneKey['worker-42:leaf']).toBe(
      updated42
    )
    expect(useAppStore.getState().runtimeAgentOrchestrationByPaneKey['worker-0:leaf']).toBe(
      held['worker-0:leaf']
    )
    const enriched42 = useAppStore.getState().agentStatusByPaneKey.get('worker-42:leaf')
    expect(enriched42?.orchestration).toEqual(updated42)
  } finally {
    entriesSpy.mockRestore()
    objectKeysSpy.mockRestore()
    statusKeysSpy.mockRestore()
    statusGetSpy.mockRestore()
    useAppStore.setState(useAppStore.getInitialState(), true)
    vi.useRealTimers()
  }
})
