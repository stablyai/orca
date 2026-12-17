import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  AGENT_CONVERSATION_REFUSAL_CODES,
  type AgentShowResult
} from '../../shared/agent-conversations/agent-conversation-contracts'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

type ChatRenameResult = { name: string | null; applied: boolean }

export const CHAT_HANDLERS: Record<string, CommandHandler> = {
  'chat rename': async ({ flags, client, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    // An empty --session must not fall back to this chat; the injected id is local-only.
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
    const result = await client
      .call<ChatRenameResult>('agentSession.rename', { sessionId, name })
      .catch((error: unknown) => {
        throw explainRenameRefusal(error, sessionId)
      })
    if (!result.result.applied) {
      throw new RuntimeClientError('invalid_argument', 'Not renamed: the name has no visible text.')
    }
    printResult(result, json, (value) => `Renamed chat to "${value.name}".`)
  },
  'chat close': async ({ flags, client, json }) => {
    const ids = parseChatCloseSessionIds(getRequiredStringFlag(flags, 'session'))
    if (ids.length === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Missing required --session: pass one or more chat session ids, comma-separated.'
      )
    }
    const force = flags.get('force') === true
    const ownId = client.isRemote ? undefined : readInjectedAgentSessionId()
    const results: ChatCloseOutcome[] = []
    let meta: RuntimeRpcSuccess<unknown>['_meta'] = { runtimeId: '' }
    let id = 'chat_close'
    for (const sessionId of ids) {
      const outcome = await closeOneChat(client, sessionId, { force, ownId }, (response) => {
        meta = response._meta
        id = response.id
      })
      results.push(outcome)
    }
    printResult({ id, ok: true, result: { results }, _meta: meta }, json, (value) =>
      value.results
        .map((r) =>
          r.status === 'refused'
            ? `${r.sessionId}: refused (${r.error})`
            : `${r.sessionId}: ${r.status}`
        )
        .join('\n')
    )
    if (results.some((r) => r.status !== 'closed')) {
      process.exitCode = 1
    }
  }
}

type ChatCloseOutcome =
  | { sessionId: string; status: 'closed' | 'not found' | 'skipped (working)' }
  | { sessionId: string; status: 'refused'; error: string }

async function closeOneChat(
  client: RuntimeClient,
  sessionId: string,
  { force, ownId }: { force: boolean; ownId: string | undefined },
  noteResponse: (response: RuntimeRpcSuccess<unknown>) => void
): Promise<ChatCloseOutcome> {
  let shown: RuntimeRpcSuccess<AgentShowResult>
  try {
    shown = await client.call<AgentShowResult>('agent.show', { id: sessionId })
  } catch (error) {
    if (isUnknownAgentRefusal(error)) {
      return { sessionId, status: 'not found' }
    }
    return refusedOrIncompatible(error, sessionId)
  }
  noteResponse(shown)
  const { orcaSessionId, kind, places } = shown.result
  if (kind !== 'chat') {
    return { sessionId, status: 'refused', error: 'not a chat; only chats can be closed here' }
  }
  if (!force && ownId !== undefined && (ownId === orcaSessionId || ownId === sessionId)) {
    return {
      sessionId,
      status: 'refused',
      error: 'this is the chat running this command; pass --force to close it'
    }
  }
  // Closing ends a turn in flight; leave busy chats alone unless the caller insists.
  if (!force && places.some((place) => place.state === 'working' || place.state === 'blocked')) {
    return { sessionId, status: 'skipped (working)' }
  }
  try {
    noteResponse(await client.call('agentSession.close', { sessionId }))
    return { sessionId, status: 'closed' }
  } catch (error) {
    return refusedOrIncompatible(error, sessionId)
  }
}

function isUnknownAgentRefusal(error: unknown): boolean {
  return (
    error instanceof Error &&
    (('code' in error && error.code === AGENT_CONVERSATION_REFUSAL_CODES.unknown) ||
      error.message === AGENT_CONVERSATION_REFUSAL_CODES.unknown)
  )
}

// An older host fails every id the same way, so throw once instead of repeating it per id.
function refusedOrIncompatible(error: unknown, sessionId: string): ChatCloseOutcome {
  if (
    error instanceof RuntimeClientError &&
    (error.code === 'method_not_found' ||
      [error.code, error.message].includes('structured_agent_session_unsupported'))
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot close chats from the CLI. Update Orca on that host, or check that it has chats turned on.'
    )
  }
  return {
    sessionId,
    status: 'refused',
    error: error instanceof Error ? error.message : String(error)
  }
}

// The runtime rejects the `orca_session_id:` prefix that `agent list` prints, so strip it here.
export function parseChatCloseSessionIds(raw: string): string[] {
  const ids = raw
    .split(',')
    .map((id) => id.trim().replace(/^orca_session_id:/, ''))
    .filter(Boolean)
  return [...new Set(ids)]
}

// The host answers with bare wire codes; say what they mean for this command.
function explainRenameRefusal(error: unknown, sessionId: string): unknown {
  if (!(error instanceof RuntimeClientError)) {
    return error
  }
  if (error.message === 'agent_session_identity_required') {
    return new RuntimeClientError(
      'agent_session_identity_required',
      `No chat with session id ${sessionId} on this host.`
    )
  }
  if (
    error.message === 'structured_agent_session_unsupported' ||
    error.code === 'method_not_found'
  ) {
    return new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot rename chats from the CLI. Update Orca on that host, or check that it has chats turned on.'
    )
  }
  return error
}
