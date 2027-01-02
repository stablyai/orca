import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { CustomCliAgentLaunch } from '#shared/rpc-contract/agent-launch/custom-cli-agent-launch-params'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { notShared } from '../../core'
import { isAgentCommand } from '../../callers/agent-command'
import { agentLaunchCallerNavigationId } from './agent-launch-caller-selection'
import { agentLaunchMovesHostWindow } from './agent-launch-tab-publication'
import { forwardCustomAgentLaunchIfRemote } from './remote-custom-agent-launch'
import { launchCustomCliAgentOnHost } from '../../../terminal/launch/launch-custom-cli-agent'

export const CUSTOM_CLI_AGENT_METHODS = [
  defineLayoutWriteMethod({
    name: 'customCliAgent.launch',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: CustomCliAgentLaunch,
    handler: async (params, context): Promise<RpcResultByMethod['customCliAgent.launch']> => {
      const forwarded = await forwardCustomAgentLaunchIfRemote(
        context,
        'customCliAgent.launch',
        params
      )
      if (forwarded) {
        return forwarded
      }
      return launchCustomCliAgentOnHost(context.runtime, params, {
        byAgent: await isAgentCommand(context),
        movesHostWindow: agentLaunchMovesHostWindow(context),
        callerNavigationId: agentLaunchCallerNavigationId(context),
        ...(context.signal ? { signal: context.signal } : {})
      })
    }
  })
]
