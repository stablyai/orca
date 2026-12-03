// Connects ConversationWorkers to the runtime's existing worker, agent-status, structured-chat,
// PTY-exit, and remote-host reconnect feeds so local chats run with zero recurring poll timers.
import type { AgentSessionStatusSummary } from '../../shared/agent-session/agent-session-wire'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { paneSignature, paneStatuses } from '../runtime/orchestration/dock/worker-dock-activity'
import { markFederatedFleetEnvironmentStale } from '../runtime/orchestration/legacy-remote-home/federated-fleet-observation-cache'
import type {
  ConversationWorkersEventHandlers,
  ConversationWorkersHost
} from './external-conversation-workers'

function chatSessionSignature(session: AgentSessionStatusSummary): string {
  return JSON.stringify([
    session.status ?? null,
    Boolean(session.hostExecutionOwned),
    session.hostExecutionPhase ?? null
  ])
}

export function runtimeConversationWorkersHost(
  runtime: OrcaRuntimeService
): ConversationWorkersHost {
  return {
    read: async (sessionIds) => {
      const { readConnectorWorkerActivity } =
        await import('../runtime/rpc/methods/orchestration/worker/connector-worker-activity')
      return readConnectorWorkerActivity(runtime, sessionIds)
    },
    subscribe: (handlers: ConversationWorkersEventHandlers) => {
      const connectedSshTargets = new Set<string>()
      const seenPaneSignatures = new Map<string, string>()
      const seenChatSignatures = new Map<string, string>()

      const unsubClient = runtime.onClientEvent(
        (event) => {
          if (event.type === 'orchestrationSessionWorkersChanged') {
            // A follow-up dispatch can reuse a worker pane or chat; drop cached phase signatures.
            seenPaneSignatures.clear()
            seenChatSignatures.clear()
            handlers.onSessionWorkersChanged(event.sessionId)
            return
          }
          if (event.type === 'sshStateChanged') {
            if (event.state.status !== 'connected') {
              connectedSshTargets.delete(event.targetId)
              return
            }
            if (!connectedSshTargets.has(event.targetId)) {
              connectedSshTargets.add(event.targetId)
              handlers.onRemoteHostReconnected(event.targetId)
            }
          }
        },
        { consumesTerminalSideEffects: false }
      )

      const unsubVerified = runtime.onOrchestrationEnvironmentVerified((environmentId) => {
        markFederatedFleetEnvironmentStale(runtime.getOrchestrationDb(), environmentId)
        handlers.onRemoteHostReconnected(environmentId)
      })

      const unsubAgentStatus = runtime.subscribeAgentStatusRowChanges((paneKey) => {
        if (!handlers.isWatchingPane(paneKey)) {
          seenPaneSignatures.delete(paneKey)
          return
        }
        const next = paneSignature(paneStatuses(runtime, paneKey), Date.now())
        if (seenPaneSignatures.get(paneKey) === next) {
          return
        }
        seenPaneSignatures.set(paneKey, next)
        handlers.onPaneChanged(paneKey)
      })

      let unsubChatStatus: (() => void) | undefined
      const checkChat = (session: AgentSessionStatusSummary) => {
        if (!handlers.isWatchingChatSession(session.sessionId)) {
          seenChatSignatures.delete(session.sessionId)
          return
        }
        const next = chatSessionSignature(session)
        if (seenChatSignatures.get(session.sessionId) === next) {
          return
        }
        seenChatSignatures.set(session.sessionId, next)
        handlers.onChatSessionChanged(session.sessionId)
      }
      const bindStructuredHost = () => {
        unsubChatStatus?.()
        unsubChatStatus = getStructuredAgentSessionHost()?.subscribeStatus({
          id: 'connector-conversation-workers',
          emit: (event) => {
            if (event.type === 'status') {
              checkChat(event.session)
            } else if (event.type === 'snapshot') {
              event.sessions.forEach(checkChat)
            } else if (event.type === 'removed') {
              for (const sessionId of event.sessionIds) {
                seenChatSignatures.delete(sessionId)
                if (handlers.isWatchingChatSession(sessionId)) {
                  handlers.onChatSessionChanged(sessionId)
                }
              }
            }
          }
        })
      }
      const unsubStructuredHostChanged = onStructuredAgentSessionHostChanged(bindStructuredHost)
      bindStructuredHost()

      return () => {
        unsubClient()
        unsubVerified()
        unsubAgentStatus()
        unsubStructuredHostChanged()
        unsubChatStatus?.()
        connectedSshTargets.clear()
        seenPaneSignatures.clear()
        seenChatSignatures.clear()
      }
    },
    subscribePtyExit: (ptyId, onExit) => runtime.subscribeToPtyExit(ptyId, onExit)
  }
}
