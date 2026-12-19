import type { CommandHandler } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

type ChatRenameResult = { name: string | null; applied: boolean }
type ChatSwitchReply =
  | { ok: true; sessionId: string; workspaceId: string; agent: string; navigated: boolean }
  | { ok: false; refusal: { code: string; message: string } }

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
  'chat switch': async ({ flags, client, json }) => {
    const session = getRequiredStringFlag(flags, 'session')
    // `agent list` prints the prefixed address; the host takes the bare id.
    const sessionId = session.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
      ? session.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
      : session
    await switchToChat(client, sessionId, json)
  }
}

/** Shows `sessionId`'s chat in the host's window, opening its tab if it was closed. */
export async function switchToChat(
  client: RuntimeClient,
  sessionId: string,
  json: boolean
): Promise<void> {
  const response = await client
    .call<ChatSwitchReply>('agentSession.reveal', { sessionId, focus: true })
    .catch((error: unknown) => {
      throw explainSwitchRefusal(error)
    })
  const reply = response.result
  if (!reply.ok) {
    throw new RuntimeClientError(reply.refusal.code, reply.refusal.message)
  }
  const chat = {
    sessionId: reply.sessionId,
    worktreeId: reply.workspaceId,
    agent: reply.agent,
    navigated: reply.navigated
  }
  printResult({ ...response, result: { chat } }, json, () =>
    chat.navigated
      ? `Asked Orca to show chat ${chat.sessionId}.`
      : `Request to show chat ${chat.sessionId} was not confirmed.`
  )
}

function explainSwitchRefusal(error: unknown): unknown {
  if (!(error instanceof RuntimeClientError)) {
    return error
  }
  // Strict params on an older host refuse the unknown focus field.
  const olderHost =
    error.code === 'method_not_found' ||
    error.message === 'structured_agent_session_unsupported' ||
    (error.code === 'invalid_argument' && /\bfocus\b/.test(error.message))
  return olderHost
    ? new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host cannot show chats from the CLI. Update Orca on that host, or check that it has chats turned on.'
      )
    : error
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
