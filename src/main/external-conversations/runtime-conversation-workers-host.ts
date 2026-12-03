// Connects ConversationWorkers to existing runtime worker, agent-status, chat, PTY-exit, and reconnect feeds.
import type { AgentSessionStatusSummary } from '../../shared/agent-session/agent-session-wire'
import { botChangeBotIds, botChangeConcerns } from '../../shared/bots/bot-change-scope'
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
    subscribe: (h: ConversationWorkersEventHandlers) => {
      const sshUp = new Map<string, boolean>()
      const seenPane = new Map<string, string>()
      const seenChat = new Map<string, string>()
      h.setUnwatchListener?.((kind, key) => (kind === 'pane' ? seenPane : seenChat).delete(key))
      const unsubClient = runtime.onClientEvent(
        (event) => {
          if (event.type === 'orchestrationSessionWorkersChanged') {
            h.onSessionWorkersChanged(event.sessionId)
          } else if (event.type === 'botsChanged' && botChangeConcerns(event, { kinds: ['bot'] })) {
            const ids = botChangeBotIds(event, ['bot'])
            h.onBotChanged?.(ids ? new Set(ids) : null)
          } else if (event.type === 'sshStateChanged') {
            const up = event.state.status === 'connected'
            if (sshUp.get(event.targetId) !== up) {
              sshUp.set(event.targetId, up)
              h.onRemoteHostReconnected(event.targetId)
            }
          }
        },
        { consumesTerminalSideEffects: false }
      )
      const unsubVerified = runtime.onOrchestrationEnvironmentVerified((envId) => {
        forgetFederatedFleetEnvironment(runtime.getOrchestrationDb(), envId)
        h.onRemoteHostReconnected(envId)
      })
      const unsubStatus = runtime.subscribeAgentStatusRowChanges((paneKey) => {
        if (!h.isWatchingPane(paneKey)) {
          seenPane.delete(paneKey)
          if (h.isReading?.()) {
            h.noteDirtyPane?.(paneKey)
          }
          return
        }
        const next = paneSignature(paneStatuses(runtime, paneKey), Date.now())
        if (seenPane.get(paneKey) !== next) {
          seenPane.set(paneKey, next)
          h.onPaneChanged(paneKey)
        }
      })
      let unsubChat: (() => void) | undefined
      const checkChat = (s: AgentSessionStatusSummary) => {
        if (!h.isWatchingChatSession(s.sessionId)) {
          seenChat.delete(s.sessionId)
          if (h.isReading?.()) {
            h.noteDirtyChatSession?.(s.sessionId)
          }
          return
        }
        const next = chatSig(s)
        if (seenChat.get(s.sessionId) !== next) {
          seenChat.set(s.sessionId, next)
          h.onChatSessionChanged(s.sessionId)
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
                if (h.isWatchingChatSession(id)) {
                  h.onChatSessionChanged(id)
                } else if (h.isReading?.()) {
                  h.noteDirtyChatSession?.(id)
                }
              }
            }
          }
        })
      }
      const unsubHost = onStructuredAgentSessionHostChanged(bindStructured)
      bindStructured()
      return () => {
        h.setUnwatchListener?.(null)
        ;[unsubClient, unsubVerified, unsubStatus, unsubHost].forEach((fn) => fn())
        unsubChat?.()
        ;[sshUp, seenPane, seenChat].forEach((c) => c.clear())
      }
    },
    subscribePtyExit: (ptyId, onExit) => runtime.subscribeToPtyExit(ptyId, onExit)
  }
}
