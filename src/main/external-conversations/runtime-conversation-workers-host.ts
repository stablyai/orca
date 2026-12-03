// Connects ConversationWorkers to the runtime's existing worker, agent-status, structured-chat,
// PTY-exit, and remote-host reconnect feeds so local chats run with zero recurring poll timers.
import type { AgentSessionStatusSummary } from '../../shared/agent-session/agent-session-wire'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { paneSignature, paneStatuses } from '../runtime/orchestration/dock/worker-dock-activity'
import { forgetFederatedFleetEnvironment } from '../runtime/orchestration/legacy-remote-home/federated-fleet-observation-cache'
import type {
  ConversationWorkersEventHandlers,
  ConversationWorkersHost
} from './external-conversation-workers'

const chatSig = (s: AgentSessionStatusSummary) =>
  JSON.stringify([s.status ?? null, Boolean(s.hostExecutionOwned), s.hostExecutionPhase ?? null])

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
      const connectedSsh = new Set<string>()
      const seenPane = new Map<string, string>()
      const seenChat = new Map<string, string>()
      const unsubClient = runtime.onClientEvent(
        (event) => {
          if (event.type === 'orchestrationSessionWorkersChanged') {
            seenPane.clear()
            seenChat.clear()
            handlers.onSessionWorkersChanged(event.sessionId)
          } else if (event.type === 'sshStateChanged') {
            const up = event.state.status === 'connected'
            if (
              (up && !connectedSsh.has(event.targetId)) ||
              (!up && connectedSsh.delete(event.targetId))
            ) {
              if (up) {
                connectedSsh.add(event.targetId)
              }
              handlers.onRemoteHostReconnected(event.targetId)
            }
          }
        },
        { consumesTerminalSideEffects: false }
      )
      const unsubVerified = runtime.onOrchestrationEnvironmentVerified((environmentId) => {
        forgetFederatedFleetEnvironment(runtime.getOrchestrationDb(), environmentId)
        handlers.onRemoteHostReconnected(environmentId)
      })
      const unsubStatus = runtime.subscribeAgentStatusRowChanges((paneKey) => {
        if (!handlers.isWatchingPane(paneKey)) {
          seenPane.delete(paneKey)
          if (handlers.isReading?.()) {
            handlers.noteDirtyPane?.(paneKey)
          }
          return
        }
        const next = paneSignature(paneStatuses(runtime, paneKey), Date.now())
        if (seenPane.get(paneKey) !== next) {
          seenPane.set(paneKey, next)
          handlers.onPaneChanged(paneKey)
        }
      })
      let unsubChat: (() => void) | undefined
      const checkChat = (session: AgentSessionStatusSummary) => {
        if (!handlers.isWatchingChatSession(session.sessionId)) {
          seenChat.delete(session.sessionId)
          if (handlers.isReading?.()) {
            handlers.noteDirtyChatSession?.(session.sessionId)
          }
          return
        }
        const next = chatSig(session)
        if (seenChat.get(session.sessionId) !== next) {
          seenChat.set(session.sessionId, next)
          handlers.onChatSessionChanged(session.sessionId)
        }
      }
      const bindStructured = () => {
        unsubChat?.()
        unsubChat = getStructuredAgentSessionHost()?.subscribeStatus({
          id: 'connector-conversation-workers',
          emit: (event) => {
            if (event.type === 'status') {
              checkChat(event.session)
            } else if (event.type === 'snapshot') {
              event.sessions.forEach(checkChat)
            } else if (event.type === 'removed') {
              for (const id of event.sessionIds) {
                seenChat.delete(id)
                if (handlers.isWatchingChatSession(id)) {
                  handlers.onChatSessionChanged(id)
                } else if (handlers.isReading?.()) {
                  handlers.noteDirtyChatSession?.(id)
                }
              }
            }
          }
        })
      }
      const unsubHostChanged = onStructuredAgentSessionHostChanged(bindStructured)
      bindStructured()
      return () => {
        ;[unsubClient, unsubVerified, unsubStatus, unsubHostChanged].forEach((fn) => fn())
        unsubChat?.()
        ;[connectedSsh, seenPane, seenChat].forEach((c) => c.clear())
      }
    },
    subscribePtyExit: (ptyId, onExit) => runtime.subscribeToPtyExit(ptyId, onExit)
  }
}
