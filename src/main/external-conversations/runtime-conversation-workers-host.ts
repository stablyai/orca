import { chatPaneKey } from '../../shared/agent-session/view/structured-agent-session-projection'
import { botChangeBotIds, botChangeConcerns } from '../../shared/bots/bot-change-scope'
import { onStructuredAgentSessionHostChanged } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { paneSignature, paneStatuses } from '../runtime/orchestration/dock/worker-dock-activity'
import { invalidateFederatedFleetEnvironment } from '../runtime/orchestration/legacy-remote-home/federated-fleet-observation-cache'
import { subscribeToPtyEndpointLoss } from '../runtime/terminal/pty-endpoint-loss-signal'
import type { ConversationWorkersHost } from './external-conversation-worker-watches'

export function runtimeConversationWorkersHost(
  runtime: OrcaRuntimeService
): ConversationWorkersHost {
  return {
    read: async (sessionIds) => {
      const { readConnectorWorkerActivity } =
        await import('../runtime/rpc/methods/orchestration/worker/connector-worker-activity')
      return readConnectorWorkerActivity(runtime, sessionIds)
    },
    subscribe: (wake) => {
      const sshConnected = new Map<string, boolean>()
      const client = runtime.onClientEvent(
        (event) => {
          if (event.type === 'orchestrationSessionWorkersChanged' && !event.progressOnly) {
            wake(`session:${event.sessionId}`)
          } else if (event.type === 'botsChanged' && botChangeConcerns(event, { kinds: ['bot'] })) {
            const ids = botChangeBotIds(event, ['bot'])
            if (ids) {
              ids.forEach((id) => wake(`bot:${id}`))
            } else {
              wake('bots')
            }
          } else if (event.type === 'sshStateChanged') {
            const up = event.state.status === 'connected'
            if (sshConnected.get(event.targetId) !== up) {
              sshConnected.set(event.targetId, up)
              wake(`host:${event.targetId}`)
            }
          }
        },
        { consumesTerminalSideEffects: false }
      )
      const verified = runtime.onOrchestrationEnvironmentVerified((id) => {
        invalidateFederatedFleetEnvironment(runtime.getOrchestrationDb(), id)
        wake(`host:${id}`)
      })
      return () => [client, verified].forEach((release) => release())
    },
    watchSurface: (surface, wake) => {
      const id = surface.slice(surface.indexOf(':') + 1)
      if (surface.startsWith('pty:')) {
        // A host can lose contact and reattach this PTY before a certified exit.
        const exit = runtime.subscribeToPtyExit(id, wake, true)
        const lost = subscribeToPtyEndpointLoss(id, wake)
        return () => {
          exit()
          lost()
        }
      }
      const chat = surface.startsWith('chat:')
      const pane = chat ? chatPaneKey(id) : id
      // The hook store holds just this chat's published status and removes it on exit.
      let seen = paneStatuses(runtime, pane)
      const phase = runtime.subscribeAgentStatusPaneChanges(pane, () => {
        const now = Date.now()
        const next = paneStatuses(runtime, pane)
        const changed = paneSignature(next, now) !== paneSignature(seen, now)
        seen = next
        if (changed) {
          wake()
        }
      })
      const rebind = chat ? onStructuredAgentSessionHostChanged(wake) : undefined
      return () => {
        phase()
        rebind?.()
      }
    }
  }
}
