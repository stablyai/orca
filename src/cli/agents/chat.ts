import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import { parseOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

type ChatRenameResult = { name: string | null; applied: boolean }
type ChatFocusResult = {
  focus: { sessionId: string; worktreeId: string | null; navigated: boolean }
}

export const CHAT_HANDLERS: Record<string, CommandHandler> = {
  'chat rename': async ({ flags, client, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    const sessionId = chatSessionId(flags, client)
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
  'chat focus': async ({ flags, client, json }) => {
    const sessionId = chatSessionId(flags, client)
    const result = await client
      .call<ChatFocusResult>('agentSession.focus', { sessionId, navigation: 'host' })
      .catch((error: unknown) => {
        throw explainFocusRefusal(error)
      })
    printResult(result, json, ({ focus }) =>
      focus.navigated
        ? `Focused chat ${focus.sessionId}.`
        : `Chat ${focus.sessionId} was not focused: its tab is not open, Orca's window did not move to it, or a newer focus request won.`
    )
  }
}

// An empty --session must not fall back to this chat; the injected id is local-only.
function chatSessionId(flags: HandlerContext['flags'], client: HandlerContext['client']): string {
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

function explainFocusRefusal(error: unknown): unknown {
  return error instanceof RuntimeClientError && error.code === 'method_not_found'
    ? new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host cannot focus chats from the CLI. Update Orca on that host.'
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
