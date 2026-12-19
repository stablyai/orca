import type { InitializeResponse, McpServer } from '../../generated/acp-protocol.generated'
import type { AcpStructuredConnection } from '../../process/acp-structured-connection'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import type { AcpSessionStartOptions, AcpSessionStarted } from '../../protocol/acp-session-setup'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { noteUndeliveredHostMcpServers } from '../../../mcp-servers/session-host-mcp-delivery'
import { acpSessionOpenFields } from '../../launch/acp-session-meta'
import { startAcpSessionClassified } from '../../launch/acp-auth-error-classifier'
import { withAcpSessionOpen } from '../../launch/acp-instructions'

type Start = (servers: McpServer[]) => Promise<AcpSessionStarted>
type StartOptions = Parameters<AcpStructuredConnection['start']>[0]
type SessionSetup = Pick<
  AcpSessionStartOptions,
  'authMethodId' | 'authenticateBeforeSession' | 'authMethodUnavailableMessage' | 'resumePreference'
>

export type AcpSessionStarter = (
  openCwd: string,
  reopen: boolean,
  resumeSessionId?: string
) => ReturnType<AcpStructuredConnection['start']>

export function createAcpSessionStarter(input: {
  connection: Pick<AcpStructuredConnection, 'start' | 'pid' | 'kept'>
  acceptSession: Parameters<AcpStructuredConnection['start']>[1]
  launch: AcpStructuredLaunch
  initialized: InitializeResponse
  launchedAtMs: number
  sessionId: string
  meta: Readonly<Record<string, unknown>> | undefined
  sessionMetaRefused: boolean
  setup: SessionSetup
  assertStarting: () => void
  logger?: StructuredAgentSessionLogger
}): AcpSessionStarter {
  const { connection, launch, initialized, sessionId, meta, sessionMetaRefused, setup, assertStarting } = input
  return (openCwd, reopen, resumeSessionId) => {
    const open = () =>
      openAcpSessionWithMcp(
        launch,
        initialized,
        (mcpServers) =>
          startAcpSessionClassified(
            connection,
            {
              cwd: openCwd,
              mcpServers,
              ...(resumeSessionId ? { sessionId: resumeSessionId } : {}),
              ...acpSessionOpenFields(launch, meta, sessionMetaRefused, reopen),
              ...setup
            } satisfies StartOptions,
            input.acceptSession,
            launch,
            input.launchedAtMs
          ),
        {
          sessionId,
          kept: Boolean(connection.kept),
          assertStarting,
          ...(input.logger ? { logger: input.logger } : {})
        }
      )
    return connection.kept ? open() : withAcpSessionOpen(launch, openCwd, open)
  }
}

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
