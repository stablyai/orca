import { expect, it, vi } from 'vitest'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { HOST_TEST_SESSION as sessionId } from './structured-agent-session-host-test-data.test-fixture'
import {
  createStructuredAgentSessionRanRecorder,
  noteStructuredAgentSessionReportedOptions
} from '../../options/structured-agent-session-ran-options'

it.each(['codex', 'claude'] as const)(
  'observes the admitted %s input before preference filtering',
  async (agent) => {
    const observe = vi.fn()
    const rig = await createQueuedMessageTestRig({
      agent: agent === 'claude' ? agent : undefined,
      hostDeps: { bindWorkerRuntime: () => observe }
    })
    try {
      const ranOptions: Record<string, string> =
        agent === 'claude' ? { effort: 'high' } : { model: 'gpt-6.2-sol', effort: 'medium' }
      rig.dispatch.mockImplementation(async (input) => {
        input.onInputPreparation?.()
        if (agent === 'claude') {
          input.onExecutionSnapshot?.()
        }
        return { state: 'admitted', ranOptions }
      })
      await rig.workingSend()
      await eventually(async () => expect(observe).toHaveBeenCalledWith(ranOptions))
      if (agent === 'claude') {
        const { sessions } = rig.host.collaboratorsForTests()
        const context = { sessions, deps: rig.host.deps, now: Date.now }
        const fence = sessions.get(sessionId)!.child!.fence
        await noteStructuredAgentSessionReportedOptions(context, sessionId, fence, {
          model: 'claude-opus-4-8'
        })
        expect(observe).toHaveBeenLastCalledWith({ model: 'claude-opus-4-8', effort: 'high' })
        const recorder = (clientMessageId: string) =>
          createStructuredAgentSessionRanRecorder(
            context,
            sessionId,
            fence,
            { clientMessageId },
            observe
          )
        const stale = recorder('old')
        recorder('new')
        observe.mockClear()
        await stale({ executed: { model: 'old' } })
        expect(observe).not.toHaveBeenCalled()
      }
    } finally {
      await rig.dispose()
    }
  }
)
