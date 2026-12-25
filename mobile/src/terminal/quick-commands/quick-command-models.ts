import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { callAgentSession } from '../../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import { readQuickCommandModels } from '../../../../src/shared/terminal/quick-commands/quick-command-model'

export function readMobileQuickCommandModels(client: RpcClient, agent: string, worktreeId: string) {
  return readQuickCommandModels((wait) =>
    callAgentSession(
      client,
      'agentSession.modelCatalog',
      { agent, worktree: `id:${worktreeId}`, ...(wait ? { waitForListing: true } : {}) },
      45000
    )
  ).catch(() => [])
}
