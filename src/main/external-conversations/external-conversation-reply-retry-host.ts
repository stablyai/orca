// The host's side of connector retries: send a kept card now, or send the restart continuation with
// a claim, as Orca itself (never a person), under the retry's own operation id.
import type { AgentJournalConnectorClaim } from '../../shared/agent-session/journal/agent-journal-bot-message-fields'
import { structuredAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { AGENT_SESSION_RESTART_CONTINUATION_MESSAGE } from '../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { structuredAgentSessionMessageSendMutation } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { ConnectorRetryDeps } from './external-conversation-reply-retries'

const CALLER = { callerKey: 'trusted-local:connector-retry' }

type RetryHost = Pick<StructuredAgentSessionHost, 'send' | 'queuedMessageSend'> & {
  deps: { store: { getRecord(sessionId: string): { lease: { runtimeFence: number } } | null } }
}

export function connectorRetryHost(
  host: () => RetryHost | null,
  resumeWorkOnRestart: () => boolean
): ConnectorRetryDeps {
  const fenceOf = (current: RetryHost, sessionId: string): number => {
    const record = current.deps.store.getRecord(sessionId)
    if (!record) {
      throw new Error('connector_retry_chat_gone')
    }
    return record.lease.runtimeFence
  }
  return {
    continueCuts: resumeWorkOnRestart,
    sendCard: async (sessionId, messageId, operationId) => {
      const current = host()
      if (!current) {
        return
      }
      const result = await current.queuedMessageSend(CALLER, {
        envelope: {
          sessionId,
          clientOperationId: operationId,
          expectedRuntimeFence: fenceOf(current, sessionId),
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: 'agentSession.queuedMessageSend',
            sessionId,
            fields: { messageId }
          })
        },
        messageId
      })
      if (!result.ok) {
        console.warn('[connector] the kept message was not sent again', result.refusal.code)
      }
    },
    sendContinuation: async (sessionId, claim: AgentJournalConnectorClaim, operationId) => {
      const current = host()
      if (!current) {
        return
      }
      const result = await current.send(
        CALLER,
        structuredAgentSessionMessageSendMutation({
          sessionId,
          clientOperationId: operationId,
          expectedRuntimeFence: fenceOf(current, sessionId),
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: AGENT_SESSION_RESTART_CONTINUATION_MESSAGE }],
            connectorClaim: claim
          }
        })
      )
      if (!result.ok) {
        console.warn('[connector] the cut request was not continued', result.refusal.code)
      }
    }
  }
}
