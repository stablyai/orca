// Updates for the user's own agent CLIs, checked and run on the host they are installed on.

import { captureAgentCliPolicy } from '../../../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  AgentCliAutoPlanParams,
  AgentCliAutoRunParams,
  AgentCliAutoResultParams,
  AgentCliUpdateCheckParams,
  AgentCliUpdateRunParams
} from '../../../../../shared/rpc-contract/host-management/agent-cli-update-params'
import {
  checkAgentCliUpdates,
  onAgentCliUpdateFinished,
  runAgentCliUpdate
} from '../../../../agent-cli-update/agent-cli-update-service'
import { defineMethod, defineStreamingMethod } from '../../core'
import { bindStructuredAgentSessionStream } from '../structured-sessions/subscriptions/structured-agent-session-status-stream'

export const AGENT_CLI_UPDATE_METHODS = [
  defineMethod({
    name: 'agentCliUpdate.autoPlan',
    permission: 'host-admin',
    share: 'not-shared',
    params: AgentCliAutoPlanParams,
    handler: async (_params, { runtime }) => {
      const fence = captureAgentCliPolicy()
      return (await runtime.agentCliAutoUpdate().get()).autoPlan(fence)
    }
  }),
  defineMethod({
    name: 'agentCliUpdate.autoRun',
    permission: 'host-admin',
    share: 'not-shared',
    params: AgentCliAutoRunParams,
    handler: async (params, { runtime }) => {
      const fence = captureAgentCliPolicy()
      return (await runtime.agentCliAutoUpdate().get()).autoRun(params, fence)
    }
  }),
  defineMethod({
    name: 'agentCliUpdate.autoResult',
    permission: 'host-admin',
    share: 'not-shared',
    params: AgentCliAutoResultParams,
    handler: async (params, { runtime }) =>
      (await runtime.agentCliAutoUpdate().get()).autoResult(params.requestId)
  }),
  defineMethod({
    name: 'agentCliUpdate.check',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentCliUpdateCheckParams,
    handler: ({ agents, refreshModelList }, { runtime }) =>
      checkAgentCliUpdates(
        runtime.requireStore().getSettings(),
        agents,
        refreshModelList ? { refreshModelList: true } : undefined
      )
  }),
  defineMethod({
    name: 'agentCliUpdate.run',
    permission: 'host-admin',
    share: 'not-shared',
    params: AgentCliUpdateRunParams,
    handler: ({ agent }, { runtime }) =>
      runAgentCliUpdate(agent, runtime.requireStore().getSettings())
  }),
  // Names each agent whose update finished, so every client checks again.
  defineStreamingMethod({
    name: 'agentCliUpdate.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, ctx, emit) => {
      let dispose = (): void => {}
      const frame = ctx.requestId ? `:${ctx.requestId}` : ''
      const stream = bindStructuredAgentSessionStream(
        ctx,
        `agentCliUpdate:${ctx.connectionId ?? 'local'}${frame}`,
        () => dispose()
      )
      if (stream.isClosed()) {
        return
      }
      dispose = onAgentCliUpdateFinished((agent) => {
        if (!stream.isClosed()) {
          emit({ agent })
        }
      })
      // Tells the client the stream is open.
      emit({ agent: null })
    }
  })
] as const
