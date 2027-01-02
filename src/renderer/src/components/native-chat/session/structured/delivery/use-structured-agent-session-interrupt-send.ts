import { AGENT_SESSION_INTERRUPT_SEND_RUNTIME_CAPABILITY } from '#shared/agent-session/lifecycle/stopping/agent-session-stop-capabilities'
import { agentInterruptsForMessage } from '#shared/agent-session/view/structured-agent-session-queued-cards'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useStructuredAgentSessionHostCapability } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import type { useStructuredAgentSessionSends } from './use-structured-agent-session-sends'

type Send = ReturnType<typeof useStructuredAgentSessionSends>['send']

/** The running turn a person can end for a message, or null where Interrupt & send is not offered. */
export function useInterruptableTurnId(
  target: RuntimeClientTarget,
  agent: string,
  chat: {
    queues: boolean
    isWorking: boolean
    hasPendingPrompt: boolean
    /** Codex would go on with its goal in a turn of its own. */
    pursuesGoal: boolean
    stopping: boolean
    turnId: string | null
  }
): string | null {
  const hostInterrupts = useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_INTERRUPT_SEND_RUNTIME_CAPABILITY
  )
  const ready = chat.queues && chat.isWorking
  const held = chat.hasPendingPrompt || chat.pursuesGoal || chat.stopping
  return hostInterrupts && agentInterruptsForMessage(agent) && ready && !held ? chat.turnId : null
}

/** An interrupting send is held as a card first, so a failure leaves it waiting, never lost. */
export function interruptingSend(
  send: Send,
  interruptWith: ((messageId: string) => Promise<void>) | undefined
): Send {
  return (text, attachments, request) => {
    if (!request?.interrupt || !interruptWith) {
      return send(text, attachments, request && { ...request, interrupt: undefined })
    }
    let messageId: string | undefined
    const sent = send(text, attachments, {
      ...request,
      onCreated: (id) => {
        messageId = id
        request.onCreated?.(id)
      }
    })
    if (sent !== false && messageId !== undefined) {
      void interruptWith(messageId)
    }
    return sent
  }
}
