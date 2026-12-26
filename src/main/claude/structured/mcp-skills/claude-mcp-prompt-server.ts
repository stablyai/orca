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
const PROMPT_INVOCATION = /^\/(\S+:\S+) \(MCP\)(?:\s|$)/u

export const claudeMcpPromptName = (text: string): string | undefined =>
  PROMPT_INVOCATION.exec(text)?.[1]

async function settledStatus(mcp: ClaudeMcpControls, prompt: string) {
  const index = claudeMcpToolIndex(mcp)
  // Plugin server names contain colons, so only the listing tells where the server name ends.
  const read = async () =>
    (await index.refresh())
      .filter(({ name }) => prompt.startsWith(`${name}:`))
      .sort((a, b) => b.name.length - a.name.length)[0]
  const current = await read()
  if (current?.status !== 'pending') {
    return current?.status
  }
  // Claude answers a reconnect once the server is connected or has failed.
  await mcp.reconnect(current.name).catch(() => {})
  index.invalidate()
  return (await read())?.status
}

/** Claude holds a turn about 2 s for its servers, then sends an unknown prompt's text to the model. */
export async function connectClaudeMcpPromptServer(
  session: ClaudeSession,
  prompt: string,
  signal?: AbortSignal
): Promise<void> {
  const mcp = session.connection?.mcp
  const budget = AbortSignal.timeout(CONNECT_BUDGET_MS)
  const status =
    mcp &&
    (await waitForPromiseWithSignal(
      settledStatus(mcp, prompt),
      signal ? AbortSignal.any([signal, budget]) : budget
    ).catch(() => {
      throwIfSignalAborted(signal)
      return undefined
    }))
  if (status !== 'connected') {
    throw new ClaudeDispatchContentError(
      `The server of MCP prompt ${prompt} is ${status ?? 'not confirmed'}`,
      agentSessionFailureFact('commandUnavailable')
    )
  }
}
