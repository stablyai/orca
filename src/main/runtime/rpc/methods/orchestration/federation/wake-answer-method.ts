import { WakeAnswerParams } from '#shared/rpc-contract/orchestration/orchestration-federation-lease-params'
import { runtimeHostWakeFreeze } from '../../../../orchestration/federation/wake/runtime-host-wake-freeze'
import { answerRestartHold } from '../../../../orchestration/federation/wake/restart-holds'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { refuseWhenWorkerFleetOff } from '../../../../orchestration/federation/worker-fleet-switch'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'

export const ORCHESTRATION_WAKE_ANSWER_METHODS = [
  // The home's answer for work this host froze after waking: go releases it, superseded stops it here.
  defineOrchestrationMethod({
    name: 'orchestration.wakeAnswer',
    access: { kind: 'writes', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WakeAnswerParams,
    handler: async (params, { runtime, orchestrationCaller }) => {
      // Only the home whose Run owns it may release it; the access rule already scopes a peer to its Run.
      if (orchestrationCaller?.kind !== 'peer') {
        throw new OrchestrationError(
          'forbidden',
          'Only the Orca that coordinates this work may answer for it after a wake. No effects were applied.'
        )
      }
      // Held after this host restarted, never started: the resumer acts on the answer.
      const restarted = answerRestartHold(runtime.parts.orchestration, {
        dispatchId: params.dispatch,
        heldAt: params.wokeAt,
        verdict: params.verdict
      })
      if (restarted) {
        return restarted
      }
      // Off, this host froze nothing after a wake, and an answer must not start the freeze.
      refuseWhenWorkerFleetOff(runtime, 'Answering for work held after a wake')
      const freeze = runtimeHostWakeFreeze(runtime)
      const result = await freeze.answer(
        params.dispatch,
        params.generation,
        params.verdict,
        params.wokeAt
      )
      if (result.status !== 'kept_frozen') {
        return result
      }
      // Stopped here, not left for a stop that may never come; unconfirmed, the host retries it itself.
      return (await freeze.settleSuperseded(params.dispatch))
        ? { status: 'stopped' as const }
        : { status: 'stop_pending' as const }
    }
  })
]
