import { AgentConversationCopyError } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { AcpRpcError } from '../transport/acp-errors'
import { observeAcpForkSupport } from '../capabilities/acp-fork-support'
import type {
  StructuredAgentSessionConversationCopyInput,
  StructuredConversationCopyResult
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-conversation-copy-input'

export async function forkAdvertised(
  connection: AcpStructuredConnection,
  input: Pick<StructuredAgentSessionConversationCopyInput, 'providerSessionId' | 'checkpoint'>,
  cwd: string,
  spec: AcpLaunchSpec,
  signal?: AbortSignal
): Promise<StructuredConversationCopyResult> {
  const initialized = await connection.initialize()
  observeAcpForkSupport(spec.agent, initialized)
  if (initialized.agentCapabilities?.sessionCapabilities?.fork == null) {
    throw new AcpRpcError(-32601, 'session/fork is not advertised')
  }
  if (connection.forkWithMapping) {
    if (input.checkpoint && !input.checkpoint.turnId) {
      throw new AgentConversationCopyError(
        'The selected response has no saved Vibe fork checkpoint.'
      )
    }
    const fork = await connection.forkWithMapping(
      input.providerSessionId,
      cwd,
      input.checkpoint?.turnId,
      signal
    )
    return { sessionId: fork.sessionId, vibeMapping: fork.mapping }
  }
  return {
    sessionId: await connection.forkSession(
      input.providerSessionId,
      cwd,
      spec.nativeCheckpoints ? input.checkpoint?.turnId : undefined
    )
  }
}
