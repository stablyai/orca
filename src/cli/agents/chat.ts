import type { CommandHandler } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import { parseOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { chatPaneKeySessionId } from '../../shared/agent-session/view/chat-pane-address'
import type { AgentShowResult } from '../../shared/agent-conversations/agent-conversation-contracts'

type ChatRenameResult = { name: string | null; applied: boolean }
type ChatCloseResult = { sessionId: string; closed: true }

export const CHAT_HANDLERS: Record<string, CommandHandler> = {
  'chat rename': async ({ flags, client, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    const sessionId = resolveChatSessionFlag(flags, client)
    const result = await client
      .call<ChatRenameResult>('agentSession.rename', { sessionId, name })
      .catch((error: unknown) => {
        throw explainChatRefusal(error, sessionId, 'rename')
      })
    if (!result.result.applied) {
      throw new RuntimeClientError('invalid_argument', 'Not renamed: the name has no visible text.')
    }
    printResult(result, json, (value) => `Renamed chat to "${value.name}".`)
  },
  'chat close': async ({ flags, client, json }) => {
    const requested = resolveChatSessionFlag(flags, client)
    const sessionId = await runningChatSession(client, requested)
    const response = await client
      .call<{ ok: true }>('agentSession.close', { sessionId })
      .catch((error: unknown) => {
        throw explainChatRefusal(error, requested, 'close')
      })
    printResult<ChatCloseResult>(
      { ...response, result: { sessionId, closed: true } },
      json,
      (value) => `Closed chat ${value.sessionId}.`
    )
  }
}

function resolveChatSessionFlag(
  flags: Parameters<CommandHandler>[0]['flags'],
  client: RuntimeClient
): string {
  // An empty --session must not fall back to this chat; the injected id is local-only.
  const rawSessionId =
    getPresentNonBlankStringFlag(flags, 'session') ??
    (client.isRemote ? undefined : readInjectedAgentSessionId())
  if (!rawSessionId) {
    throw new RuntimeClientError(
      'invalid_argument',
      client.isRemote
        ? 'Missing required --session: on a paired host, name the chat by its session id.'
        : 'Missing required --session: this is not running inside a chat, so name the chat by its session id.'
    )
  }
  // Accept copied chat tab IDs and the `orca_session_id:` address `orca agent list` prints.
  const reference = normalizeAgentReference(rawSessionId)
  return parseOrcaSessionAddress(reference) ?? reference
}

// `orca agent list` prints a chat's /clear root, but its tab holds the session running it now.
async function runningChatSession(client: RuntimeClient, sessionId: string): Promise<string> {
  const shown = await client
    .call<AgentShowResult>('agent.show', { id: sessionId })
    .catch((error: unknown) => {
      if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
        return null
      }
      throw error
    })
  if (!shown) {
    return sessionId
  }
  if (shown.result.kind !== 'chat') {
    throw new RuntimeClientError(
      'invalid_argument',
      `${sessionId} is a terminal agent, not a chat. Close its terminal with \`orca terminal close\`.`
    )
  }
  const running = shown.result.places
    .map((place) => chatPaneKeySessionId(place.paneKey))
    .find((id) => id !== null)
  return running ?? sessionId
}

// The host answers with bare wire codes; say what they mean for this command.
function explainChatRefusal(error: unknown, sessionId: string, verb: 'rename' | 'close'): unknown {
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
      `This Orca host cannot ${verb} chats from the CLI. Update Orca on that host, or check that it has chats turned on.`
    )
  }
  return error
}
