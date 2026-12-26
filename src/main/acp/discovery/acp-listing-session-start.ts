import { retryAcpRequest } from '../protocol/acp-request-retry'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AcpStructuredOptions } from '../options/acp-structured-options'
import type { AcpSessionStarted, AcpSessionStartOptions } from '../protocol/acp-session-setup'
import { AcpAgentError } from '../transport/acp-errors'

// OpenCode can answer -32603 while its providers are still opening; a later attempt lists them.
export async function startListingSession(
  connection: { start(options: AcpSessionStartOptions): Promise<AcpSessionStarted> },
  workspace: string,
  operation?: StructuredAgentResolutionOperation,
  auth?: Pick<
    AcpSessionStartOptions,
    'authMethodId' | 'authenticateBeforeSession' | 'authMethodUnavailableMessage'
  >
): Promise<AcpSessionStarted> {
  return retryAcpRequest(
    () => connection.start({ cwd: workspace, mcpServers: [], ...auth }),
    {
      signal: operation?.signal,
      assertCurrent: () => assertStructuredAgentResolutionCurrent(operation)
    },
    (error) => error instanceof AcpAgentError && error.code === -32603
  )
}

/** Reads what the session starts on, and every model of an agent whose own menu leaves some out. */
export async function adoptListingSession(
  options: AcpStructuredOptions,
  connection: { requestExtension?(method: string, params: unknown): Promise<unknown> },
  started: AcpSessionStarted
): Promise<void> {
  options.adoptSession(started.response, 'new')
  const { listModels } = options.dialect
  if (listModels && connection.requestExtension) {
    options.fullModelList = await listModels(
      (method, params) => connection.requestExtension!(method, params),
      started.sessionId
    )
  }
}
