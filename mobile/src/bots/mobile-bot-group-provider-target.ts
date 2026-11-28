import { AGENT_SESSION_SELECT_PROVIDER_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { PhoneBot } from './host-bots-operations'

export type MobileBotGroupProviderTarget = {
  client: RpcClient
  sessionId: string
  worktreeId: string
  executionHost?: ExecutionHostId
  hostCapabilities?: readonly string[] | null
  activeFallback: string | null
}

/** Resolves the single addressed bot's owning-host switch target; offline/unrelayed/unsupported remote members return null. */
export function resolveMobileBotGroupProviderTarget(args: {
  client: RpcClient
  selectProvider: boolean
  selectedMember: { botId: string; sessionId: string } | undefined
  selectedBot: Pick<PhoneBot, 'id' | 'folderWorkspaceId' | 'agent'> | undefined
  selectedSessionAgent: string | null | undefined
  readerAgent: string | null | undefined
  remoteExecutionHostId: ExecutionHostId | undefined
  remoteClient: RpcClient | null
  remoteCapabilities: readonly string[] | null
  remoteBot: Pick<PhoneBot, 'id' | 'chatSessionId' | 'folderWorkspaceId' | 'agent'> | undefined
}): MobileBotGroupProviderTarget | null {
  if (args.selectedMember && args.selectedBot) {
    if (!args.selectProvider) {
      return null
    }
    return {
      client: args.client,
      sessionId: args.selectedMember.sessionId,
      worktreeId: folderWorkspaceKey(args.selectedBot.folderWorkspaceId),
      activeFallback: args.selectedSessionAgent ?? args.readerAgent ?? args.selectedBot.agent
    }
  }
  if (
    !args.remoteExecutionHostId ||
    !args.remoteClient ||
    !args.selectProvider ||
    !args.remoteCapabilities?.includes(AGENT_SESSION_SELECT_PROVIDER_RUNTIME_CAPABILITY) ||
    !args.remoteBot?.chatSessionId
  ) {
    return null
  }
  return {
    client: args.remoteClient,
    sessionId: args.remoteBot.chatSessionId,
    worktreeId: folderWorkspaceKey(args.remoteBot.folderWorkspaceId),
    executionHost: args.remoteExecutionHostId,
    hostCapabilities: args.remoteCapabilities,
    activeFallback: args.remoteBot.agent
  }
}
