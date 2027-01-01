import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useStructuredAgentSessionHostStopsConversation } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { agentStopDisplayStatus } from '#shared/agent-status/lifecycle/agent-stop-display-status'
import type { StructuredAgentSessionMutate } from './use-structured-agent-session-mutate'
import type { StructuredAgentSessionWriteValue } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-write-method'
import { useStructuredAgentSessionStopPress } from './use-structured-agent-session-stop-press'
import type { useStructuredAgentSessionTransportState } from '../use-structured-agent-session-transport-state'

export function stopStructuredAgentSessionBackgroundTask(
  mutate: StructuredAgentSessionMutate,
  taskId?: string
) {
  return mutate('agentSession.cancel', 'agentSession.cancel', {
    turnId: 'background-tasks',
    scope: 'background-tasks',
    ...(taskId ? { taskId } : {})
  })
}

/** This session's Stop: whether the chat reads "Stopping…", and the request itself. */
export function useStructuredAgentSessionStop(input: {
  sessionId: string
  target: RuntimeClientTarget
  transportState: Pick<
    ReturnType<typeof useStructuredAgentSessionTransportState>,
    'fence' | 'isWorking'
  >
  /** The host says a person's Stop is still ending this session's work. */
  hostStopping: boolean
  mutate: StructuredAgentSessionMutate
}): {
  stopping: boolean
  /** This client's Stop request is in flight. */
  pressed: boolean
  /** Untargeted Stop works before a turn opens; older hosts can stop only opened, named turns. */
  stopsConversation: boolean
  stop: (turnId: string | null, stopSends: () => void) => Promise<unknown>
  confirmGoalStop: (target: {
    id: string
    fence: number
  }) => Promise<StructuredAgentSessionWriteValue<'agentSession.cancel'> | null>
} {
  const { sessionId, target, transportState, hostStopping, mutate } = input
  const press = useStructuredAgentSessionStopPress(sessionId)
  const stopsConversation =
    useStructuredAgentSessionHostStopsConversation(target) && transportState.fence !== null
  return {
    stopping:
      agentStopDisplayStatus({
        working: transportState.isWorking,
        hostStopping,
        stopPressed: press.pressed
      }) === 'stopping',
    pressed: press.pressed,
    stopsConversation,
    confirmGoalStop: ({ id, fence }) => {
      if (!stopsConversation || fence !== transportState.fence || press.pressed) {
        return Promise.resolve(null)
      }
      return press.track(() =>
        mutate('agentSession.cancel', 'agentSession.cancel', {
          goalStopRecoveryId: id
        })
      )
    },
    stop: (turnId, stopSends) => {
      // Withdraw local unsent work; retain host-held cards for the host to pause visibly across devices.
      if (stopsConversation) {
        stopSends()
        return press.track(() => mutate('agentSession.cancel', 'agentSession.cancel', {}))
      }
      if (!turnId) {
        return Promise.resolve(null)
      }
      stopSends()
      return press.track(() => mutate('agentSession.cancel', 'agentSession.cancel', { turnId }))
    }
  }
}
