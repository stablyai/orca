// #67602: a graph reply used to enumerate the whole app store even with no changed contexts.
import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '../status-ownership/accepted-agent-statuses'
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
