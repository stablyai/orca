import { chatPaneKey } from '../../shared/agent-session/view/structured-agent-session-projection'
import { botChangeConcerns } from '../../shared/bots/bot-change-scope'
import { onStructuredAgentSessionHostChanged } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { paneSignature, paneStatuses } from '../runtime/orchestration/dock/worker-dock-activity'
import { invalidateFederatedFleetEnvironment } from '../runtime/orchestration/legacy-remote-home/federated-fleet-observation-cache'
import { subscribeToPtyEndpointLoss } from '../runtime/terminal/pty-endpoint-loss-signal'
import type { ConversationWorkersHost } from './external-conversation-worker-watches'

export function runtimeConversationWorkersHost(
  runtime: OrcaRuntimeService
): ConversationWorkersHost {
  const hosts = new Map<string, (() => void) | undefined>()
  return {
    read: async (sessionIds) => {
      const { readConnectorWorkerActivity } =
        await import('../runtime/rpc/methods/orchestration/worker/connector-worker-activity')
      return readConnectorWorkerActivity(runtime, sessionIds)
    },
    subscribe: (wake) => {
      const acceptingBots = () =>
        new Set(
          runtime.bots.enabled()
            ? runtime.bots
                .list()
                .filter((bot) => !bot.paused)
                .map((bot) => bot.id)
            : []
        )
      let accepting = acceptingBots()
      const client = runtime.onClientEvent(
        (event) => {
          if (event.type === 'orchestrationSessionWorkersChanged' && !event.progressOnly) {
            wake(`session:${event.sessionId}`)
          } else if (event.type === 'botsChanged' && botChangeConcerns(event, { kinds: ['bot'] })) {
            const next = acceptingBots()
            for (const id of accepting.symmetricDifference(next)) {
              wake(`bot:${id}`)
            }
            accepting = next
          }
        },
        { consumesTerminalSideEffects: false }
      )
      const verified = runtime.onOrchestrationEnvironmentVerified((id) => {
        if (hosts.has(id)) {
          hosts.set(
            id,
            invalidateFederatedFleetEnvironment(runtime.getExistingOrchestrationDb(), id)
          )
          wake(`host:${id}`)
        }
      })
      return () => {
        ;[client, verified, ...hosts.values()].forEach((release) => release?.())
        hosts.clear()
      }
    },
    watchSurface: (surface, wake) => {
      const id = surface.slice(surface.indexOf(':') + 1)
      if (surface.startsWith('host:')) {
        hosts.set(id, undefined)
        return () => {
          hosts.get(id)?.()
          hosts.delete(id)
        }
      }
      if (surface.startsWith('pty:')) {
        const exit = runtime.subscribeToPtyExit(id, wake, true)
        const lost = subscribeToPtyEndpointLoss(id, wake)
        return () => {
          exit()
          lost()
        }
      }
      const chat = surface.startsWith('chat:')
      const pane = chat ? chatPaneKey(id) : id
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
