import type { AgentSessionModPaneResult } from '../../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import {
  AgentSessionModPaneParams,
  AgentSessionModPanesSubscribeParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mod-pane-params'
import { defineMethod, defineStreamingMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { bindStructuredAgentSessionStream } from '../subscriptions/structured-agent-session-status-stream'
import { structuredAgentSessionModPaneSubscriptionId } from '../subscriptions/structured-agent-session-subscription-id'

// Pane reads and presses talk to the running agent directly, outside the conversation's mutation
// queue, as `/mcp` does.
export const STRUCTURED_AGENT_SESSION_MOD_PANE_METHODS = [
  defineStreamingMethod({
    name: 'agentSession.subscribeModPanes',
    permission: 'workspace',
    share: 'not-shared',
    // A pane press runs the mod's own code, so a team Member neither presses nor sees panes.
    callers: {
      phone: 'refused',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: AgentSessionModPanesSubscribeParams,
    handler: async ({ sessionId }, ctx, emit) => {
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      const subscriptionId = structuredAgentSessionModPaneSubscriptionId(ctx, sessionId)
      let dispose = (): void => {}
      const stream = bindStructuredAgentSessionStream(ctx, subscriptionId, () => dispose())
      if (stream.isClosed()) {
        return
      }
      // The chat may not have a record or a running agent yet: every agent that draws panes is
      // asked, and each says the current roster at once.
      const stops = host.deps.agents
        .registrations()
        .flatMap(({ adapter }) => adapter.modPanes?.() ?? [])
        .map((panes) => panes.subscribe(sessionId, emit))
      dispose = () => {
        for (const stop of stops) {
          stop()
        }
      }
      if (stream.isClosed()) {
        dispose()
      }
    }
  }),
  defineMethod({
    name: 'agentSession.modPane',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'refused',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: AgentSessionModPaneParams,
    handler: async ({ sessionId, operation }, ctx): Promise<AgentSessionModPaneResult> => {
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      const saved = host.deps.store.getRecord(sessionId)
      const panes = saved && host.deps.agents.registration(saved.provider)?.adapter.modPanes?.()
      return panes ? panes.act(sessionId, operation) : { status: 'unsupported' }
    }
  })
]
