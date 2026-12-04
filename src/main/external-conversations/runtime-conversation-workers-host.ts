import { chatPaneKey } from '../../shared/agent-session/view/structured-agent-session-projection'
import { agentBackgroundWait } from '../../shared/agent-status/lifecycle/agent-background-wait'
import { botChangeBotIds, botChangeConcerns } from '../../shared/bots/bot-change-scope'
import { onStructuredAgentSessionHostChanged } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { paneStatuses } from '../runtime/orchestration/dock/worker-dock-activity'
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
          if (event.type === 'orchestrationSessionWorkersChanged') {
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
      return () => {
        client()
        verified()
      }
    },
    watchSurface: (surface, wake) => {
      const id = surface.slice(surface.indexOf(':') + 1)
      if (surface.startsWith('pty:')) {
        let live = true
        let exit = () => {}
        const bind = () => {
          let armed = false
          exit = runtime.subscribeToPtyExit(id, () => {
            wake()
            if (armed && runtime.getPtyLivenessVerdict(id)?.status === 'unverifiable') {
              queueMicrotask(() => {
                if (live) {
                  bind()
                }
              })
            }
          })
          armed = true
        }
        bind()
        const lost = subscribeToPtyEndpointLoss(id, wake)
        return () => {
          live = false
          exit()
          lost()
        }
      }
      const chat = surface.startsWith('chat:')
      const pane = chat ? chatPaneKey(id) : id
      // The hook store holds just this chat's published status and removes it on exit.
      const signature = () =>
        JSON.stringify(
          paneStatuses(runtime, pane).map((row) => [
            row.state,
            row.structuredHost,
            row.restoredUnconfirmed,
            Boolean(agentBackgroundWait(row))
          ])
        )
      let seen = signature()
      const phase = runtime.subscribeAgentStatusPaneChanges(pane, () => {
        const next = signature()
        if (next !== seen) {
          seen = next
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
