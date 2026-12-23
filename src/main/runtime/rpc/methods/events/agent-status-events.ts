import { defineMethod, notShared, type RpcContext } from '../../core'
import { resolveCliAgentStatusFilter } from '../../../agent-status-events/cli-agent-status-filter'
import {
  AgentStatusEventStartSchema,
  AgentStatusEventSubscriptionSchema
} from '../../../../../shared/rpc-contract/events/agent-status-events'

function cliCallerKey({ caller, callerScope, clientKind, plugin }: RpcContext): string {
  if (
    !plugin &&
    clientKind === undefined &&
    caller?.kind === 'local-cli' &&
    callerScope?.kind === 'owner'
  ) {
    return 'local-cli'
  }
  if (
    !plugin &&
    caller?.kind === 'paired-device' &&
    caller.agent === true &&
    clientKind === 'runtime' &&
    callerScope?.kind === 'runtime-paired' &&
    !callerScope.browser
  ) {
    return `paired-cli:${caller.deviceId}`
  }
  throw Object.assign(new Error('Event subscriptions require the local or paired Orca CLI.'), {
    code: 'forbidden'
  })
}

export const AGENT_STATUS_EVENT_METHODS = [
  defineMethod({
    name: 'events.agentStatusStart',
    ...notShared('workspace'),
    params: AgentStatusEventStartSchema,
    handler: async (params, context) => {
      const callerKey = cliCallerKey(context)
      const filter = await resolveCliAgentStatusFilter(context.runtime, params)
      return { subscriptionId: context.runtime.agentStatusEvents.start(callerKey, filter) }
    }
  }),
  defineMethod({
    name: 'events.agentStatusRead',
    ...notShared('workspace'),
    params: AgentStatusEventSubscriptionSchema,
    handler: (params, context) =>
      context.runtime.agentStatusEvents.read(
        cliCallerKey(context),
        params.subscriptionId,
        context.signal
      )
  }),
  defineMethod({
    name: 'events.agentStatusStop',
    ...notShared('workspace'),
    params: AgentStatusEventSubscriptionSchema,
    handler: (params, context) => {
      context.runtime.agentStatusEvents.stop(cliCallerKey(context), params.subscriptionId)
      return { stopped: true }
    }
  })
]
