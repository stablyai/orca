// Preserve the MCP server an agent's start rejection blamed across acquisition error wrapping.

import { readFailedMcpServer } from '../../shared/agent-session/failures/agent-session-mcp-server-failure'
import { findInErrorChain } from './provider-error-chain'

export function withProviderFailedMcpServer<TError extends Error>(
  error: TError,
  server: string
): TError {
  return Object.assign(error, { providerFailedMcpServer: server })
}

export function providerFailedMcpServerOf(error: unknown): string | undefined {
  return findInErrorChain(error, (inner) =>
    'providerFailedMcpServer' in inner
      ? readFailedMcpServer(inner.providerFailedMcpServer)
      : undefined
  )
}
