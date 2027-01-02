import { ToolCallerParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { checkSharedToolProcessCaller } from '../../../../agent-session/environment/shared-tool-process-callers'
import { defineMethod } from '../../../core'

export const STRUCTURED_AGENT_SESSION_TOOL_CALLER_METHODS = [
  defineMethod({
    // A tool in a process several chats share trades its session's token for that chat's identity.
    name: 'agentSession.toolCaller',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ToolCallerParams,
    handler: async (params, ctx): Promise<{ env: Readonly<Record<string, string>> | null }> => {
      // The runtime socket admits only this host's local CLI and the 32-byte session token
      // (0600 file under 0700) authorizes the chat. The transport attests local-cli, not a peer
      // PID; params.callerPid is advisory and never treated as transport attestation.
      if (ctx.caller?.kind !== 'local-cli') {
        throw new Error('forbidden')
      }
      return { env: await checkSharedToolProcessCaller(params.token, params.callerPid) }
    }
  })
]
