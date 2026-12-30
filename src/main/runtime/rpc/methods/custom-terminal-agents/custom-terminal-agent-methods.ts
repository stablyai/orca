import { CustomTerminalAgentLaunch } from '#shared/rpc-contract/agent-launch/custom-terminal-agent-launch-params'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { notShared } from '../../core'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { launchCustomTerminalAgentOnHost } from '../../../terminal/launch/launch-custom-terminal-agent'

export const CUSTOM_TERMINAL_AGENT_METHODS = [
  defineLayoutWriteMethod({
    name: 'customTerminalAgent.launch',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: CustomTerminalAgentLaunch,
    handler: (params, { runtime, caller }) =>
      launchCustomTerminalAgentOnHost(runtime, params, { userAct: !isAgentRpcCaller(caller) })
  })
]
