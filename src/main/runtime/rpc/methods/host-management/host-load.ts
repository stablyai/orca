import { defineMethod } from '../../core'
import { collectHostLoadSummary } from '../../../../memory/host-load-summary'
import { listAgentConversations } from '../../../agent-conversations/agent-conversation-list'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { HostLoadSummary } from '../../../../../shared/diagnostics/host-load-summary'

// Only counts leave this host, so no workspace page may cut them short.
const EVERY_WORKSPACE = Number.MAX_SAFE_INTEGER

export const HOST_LOAD_METHODS = [
  defineMethod({
    name: 'host.load',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }): Promise<HostLoadSummary> =>
      collectHostLoadSummary(async () => {
        // Agents in SSH workspaces run on, and load, that SSH machine.
        const here = (await listAgentConversations(runtime, {}, EVERY_WORKSPACE)).agents.filter(
          (agent) => (agent.hostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID
        )
        return {
          live: here.length,
          working: here.filter((agent) => agent.state === 'working').length
        }
      })
  })
]
