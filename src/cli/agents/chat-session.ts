import { getPresentStringFlag } from '../arguments/flags'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import type {
  AgentReadResult,
  AgentShowResult
} from '../../shared/agent-conversations/agent-conversation-contracts'
import type { AgentSessionHistoryResult } from '../../shared/agent-session/agent-session-wire'
import type { AgentSessionWireRefusal } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

/** `--session`, or the chat this runs in. An empty --session must not fall back to this chat; the
 *  injected id is local-only. */
export function requireChatSessionId(
  flags: Map<string, string | boolean>,
  client: Pick<RuntimeClient, 'isRemote'>
): string {
  const sessionId =
    getPresentStringFlag(flags, 'session') ??
    (client.isRemote ? undefined : readInjectedAgentSessionId())
  if (!sessionId) {
    throw new RuntimeClientError(
      'invalid_argument',
      client.isRemote
        ? 'Missing required --session: on a paired host, name the chat by its session id.'
        : 'Missing required --session: this is not running inside a chat, so name the chat by its session id.'
    )
  }
  return sessionId
}

export async function readChatAgent(client: RuntimeClient, sessionId: string): Promise<string> {
  const { result } = await client.call<AgentReadResult>('agent.read', { id: sessionId, limit: 1 })
  if (result.kind !== 'chat' || !result.agent) {
    throw new RuntimeClientError('invalid_argument', `${sessionId} is not a chat.`)
  }
  return result.agent
}

/** The chat's workspace, named as the composer's agent picker names it for another agent's models;
 *  undefined when the chat is open nowhere or the host predates `agent show`. */
export async function readChatWorkspaceSelector(
  client: RuntimeClient,
  sessionId: string
): Promise<string | undefined> {
  const shown = await client
    .call<AgentShowResult>('agent.show', { id: sessionId })
    .catch(() => null)
  const worktreeId = shown?.result.places[0]?.worktreeId
  return worktreeId ? `id:${worktreeId}` : undefined
}

/** The chat's write fence, read before its options so a switch in between refuses a stale pick. */
export async function readChatFence(client: RuntimeClient, sessionId: string) {
  const response = await client.call<AgentSessionHistoryResult>('agentSession.history', {
    sessionId,
    direction: 'tail',
    limit: 1
  })
  const fence = response.result.page.fence
  if (fence === undefined) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      "This Orca host can't change a chat's model from the CLI. Update Orca on that host."
    )
  }
  return { fence, runtimeId: response._meta.runtimeId }
}

export function chatRefusalError(
  refusal: AgentSessionWireRefusal,
  prefix = ''
): RuntimeClientError {
  return new RuntimeClientError(refusal.code, `${prefix}${refusal.message}`)
}
