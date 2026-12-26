import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import type { ClaudeMcpControls } from '../../sdk-transport/claude-agent-sdk-control-requests'
import type { ClaudeSession } from '../claude-structured-session-state'
import { ClaudeDispatchContentError } from '../dispatch/claude-structured-dispatch-content'
import { claudeMcpToolIndex } from '../mcp-apps/claude-mcp-tool-index'

const CONNECT_BUDGET_MS = 10_000
const PROMPT_INVOCATION = /^\/([^:\s]+):\S+ \(MCP\)(?:\s|$)/u

export const claudeMcpPromptServer = (text: string): string | undefined =>
  PROMPT_INVOCATION.exec(text)?.[1]

async function settledStatus(mcp: ClaudeMcpControls, server: string) {
  const index = claudeMcpToolIndex(mcp)
  const status = async () => (await index.refresh()).find(({ name }) => name === server)?.status
  const current = await status()
  if (current !== 'pending') {
    return current
  }
  // Claude answers a reconnect once the server is connected or has failed.
  await mcp.reconnect(server).catch(() => {})
  index.invalidate()
  return status()
}

/** Claude holds a turn about 2 s for its servers, then sends an unknown prompt's text to the model. */
export async function connectClaudeMcpPromptServer(
  session: ClaudeSession,
  server: string,
  signal?: AbortSignal
): Promise<void> {
  const mcp = session.connection?.mcp
  if (!mcp) {
    return
  }
  const budget = AbortSignal.timeout(CONNECT_BUDGET_MS)
  const status = await waitForPromiseWithSignal(
    settledStatus(mcp, server),
    signal ? AbortSignal.any([signal, budget]) : budget
  ).catch(() => {
    throwIfSignalAborted(signal)
    return budget.aborted ? 'pending' : undefined
  })
  if (status !== undefined && status !== 'connected') {
    throw new ClaudeDispatchContentError(
      `MCP server ${server} is ${status}`,
      agentSessionFailureFact('commandUnavailable')
    )
  }
}
