import type { InitializeResponse, McpServer } from '../../generated/acp-protocol.generated'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import type { AcpSessionStarted } from '../../protocol/acp-session-setup'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { noteUndeliveredHostMcpServers } from '../../../mcp-servers/session-host-mcp-delivery'

type Start = (servers: McpServer[]) => Promise<AcpSessionStarted>

export type AcpSessionMcpOpener = (
  servers: readonly McpServer[],
  initialized: InitializeResponse,
  open: Start
) => Promise<AcpSessionStarted>

export async function openAcpSessionWithMcp(
  launch: Pick<AcpStructuredLaunch, 'spec' | 'mcpServers'>,
  initialized: InitializeResponse,
  start: Start,
  session: {
    sessionId: string
    kept?: boolean
    assertStarting: () => void
    logger?: StructuredAgentSessionLogger
  }
): Promise<AcpSessionStarted> {
  const offered = launch.mcpServers ?? []
  if (!launch.spec.openSessionWithMcp || session.kept || offered.length === 0) {
    return start(offered)
  }
  let sent = offered
  const opened = await launch.spec.openSessionWithMcp(offered, initialized, (servers) => {
    session.assertStarting()
    sent = servers
    return start(servers)
  })
  if (sent.length < offered.length) {
    session.assertStarting()
    const sentNames = new Set(sent.map(({ name }) => name))
    const skipped = new Set(offered.map(({ name }) => name).filter((name) => !sentNames.has(name)))
    noteUndeliveredHostMcpServers(session.sessionId, skipped)
    session.logger?.warn('ACP chat opened without some MCP servers', {
      scope: 'acp-mcp-start',
      agent: launch.spec.agent,
      sessionId: session.sessionId,
      servers: [...skipped]
    })
  }
  return opened
}
