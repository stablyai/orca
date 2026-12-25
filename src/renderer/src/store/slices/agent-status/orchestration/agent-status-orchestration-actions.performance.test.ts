// #67602: a graph reply used to enumerate the whole app store even with no changed contexts.
import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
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
