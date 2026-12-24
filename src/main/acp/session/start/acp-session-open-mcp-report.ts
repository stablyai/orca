import type { StructuredAgentSessionProviderOpenInput } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import type { InitializeResponse } from '../../generated/acp-protocol.generated'
import { type AcpSessionOpenOptions, withAcpSessionOpen } from '../../launch/acp-session-open'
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
  open: () => Promise<T>,
  options?: AcpSessionOpenOptions
): Promise<T> {
  // A kept agent already has its session and servers.
  if (input.connection.kept) {
    return open()
  }
  const names = (input.launch.mcpServers ?? [])
    .filter((server) => acpAgentTakesMcpServer(server, initialized))
    .map((server) => server.name)
  if (names.length === 0) {
    return withAcpSessionOpen(input.launch, cwd, open, options)
  }
  input.onStartingMcpServers?.(names)
  try {
    return await withAcpSessionOpen(input.launch, cwd, open, options)
  } finally {
    input.onStartingMcpServers?.([])
  }
}
