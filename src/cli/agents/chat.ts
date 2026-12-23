import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../shared/agent-session/identity/orca-session-address'
import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import { parseOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

type ChatRenameResult = { name: string | null; applied: boolean }

export const CHAT_HANDLERS: Record<string, CommandHandler> = {
  'chat close': async ({ flags, client, json }) => {
    const value = getRequiredStringFlag(flags, 'session').trim()
    const sessionId = parseOrcaSessionAddress(value) ?? (isOrcaSessionId(value) ? value : null)
    if (!sessionId) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Use --session with a chat ID from orca agent list.'
      )
    }
    // A host without idle admission must reject this request, never execute its ordinary close.
    const result = await client
      .call<{ ok: true; closed: true; sessionId: string; liveSessionId: string }>(
        'agentSession.close',
        { idleSessionId: sessionId }
      )
      .catch((error: unknown) => {
        throw explainChatRefusal(error, sessionId, 'close')
      })
    if (
      result.result?.ok !== true ||
      result.result.closed !== true ||
      result.result.sessionId !== sessionId ||
      !isOrcaSessionId(result.result.liveSessionId)
    ) {
      throw new RuntimeClientError(
        'close_unconfirmed',
        'Chat closure was not confirmed. Check the chat before trying again.'
      )
    }
    printResult(result, json, (r) => `Closed chat ${r.sessionId}. Its history is still available.`)
  },
  'chat rename': async ({ flags, client, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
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
    const sessionId = parseOrcaSessionAddress(reference) ?? reference
    const result = await client
      .call<ChatRenameResult>('agentSession.rename', { sessionId, name })
      .catch((error: unknown) => {
        throw explainChatRefusal(error, sessionId, 'rename')
      })
    if (!result.result.applied) {
      throw new RuntimeClientError('invalid_argument', 'Not renamed: the name has no visible text.')
    }
    printResult(result, json, (value) => `Renamed chat to "${value.name}".`)
  }
}

// The host answers with bare wire codes; say what they mean for this command.
function explainChatRefusal(
  error: unknown,
  sessionId: string,
  action: 'rename' | 'close'
): unknown {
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
    error.code === 'method_not_found' ||
    (action === 'close' &&
      error.code === 'invalid_argument' &&
      /idleSessionId|expected string|^required$|^invalid input/i.test(error.message))
  ) {
    return new RuntimeClientError(
      'incompatible_runtime',
      `This Orca host cannot ${action} chats from the CLI. Update Orca on that host, or check that it has chats turned on.`
    )
  }
  return error
}
