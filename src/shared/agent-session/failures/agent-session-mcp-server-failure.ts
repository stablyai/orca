import type { AgentSessionFailureFact } from './agent-session-failure'
import type { AgentSessionFailureSay } from './agent-session-failure-copy'

// A configured MCP server name: one line, no parentheses or control characters, bounded.
const MCP_SERVER_NAME = /^[^()\p{Cc}]{1,128}$/u

/** The MCP server a failed start blamed, as a reader meets it; undefined unless it is a name. */
export function readFailedMcpServer(value: unknown): string | undefined {
  const name = typeof value === 'string' ? value.trim() : ''
  return MCP_SERVER_NAME.test(name) ? name : undefined
}

/** A failed start's lead: `failed` alone, or after the MCP server the agent blamed and how to fix it. */
export function mcpServerFailureLead(
  fact: AgentSessionFailureFact,
  say: AgentSessionFailureSay,
  failed: string
): string[] {
  const server = fact.failedMcpServer
  return server ? [say('mcpServerFailed', { server }), failed] : [failed]
}
