import type { StructuredAgentSessionProviderOpenInput } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import type { InitializeResponse } from '../../generated/acp-protocol.generated'
import { withAcpSessionOpen } from '../../launch/acp-instructions'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import { acpAgentTakesMcpServer } from '../../protocol/acp-session-setup'

/** Agents such as OpenCode answer a session open only after every MCP server connected or timed out. */
export async function openAcpSessionReportingMcpServers<T>(
  input: Pick<StructuredAgentSessionProviderOpenInput, 'onStartingMcpServers'> & {
    launch: AcpStructuredLaunch
    connection: { kept?: unknown }
  },
  initialized: InitializeResponse,
  cwd: string,
  open: () => Promise<T>
): Promise<T> {
  // A kept agent already has its session and servers.
  if (input.connection.kept) {
    return open()
  }
  const hidden = input.launch.orcaOrchestrationMcp?.serverName
  const names = (input.launch.mcpServers ?? [])
    .filter((server) => server.name !== hidden && acpAgentTakesMcpServer(server, initialized))
    .map((server) => server.name)
  if (names.length === 0) {
    return withAcpSessionOpen(input.launch, cwd, open)
  }
  input.onStartingMcpServers?.(names)
  try {
    return await withAcpSessionOpen(input.launch, cwd, open)
  } finally {
    input.onStartingMcpServers?.([])
  }
}
