import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import {
  CHAT_MOVE_GRANT_ENV,
  readInjectedAgentSessionId
} from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'

type ChatRenameResult = { name: string | null; applied: boolean }

export const CHAT_HANDLERS: Record<string, CommandHandler> = {
  'chat move': async ({ flags, client, json }) => {
    const worktree = getRequiredStringFlag(flags, 'worktree').trim()
    const sessionId = readInjectedAgentSessionId()
    const grant = process.env[CHAT_MOVE_GRANT_ENV]
    if (client.isRemote || !sessionId || !grant || !worktree) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Run inside the chat to move and specify a local workspace.'
      )
    }
    const result = await client.call<{ outcome: 'queued' | 'unchanged'; workspaceId: string }>(
      'chat.moveSelf',
      { sessionId, grant, worktree }
    )
    printResult(result, json, (value) =>
      value.outcome === 'queued'
        ? 'Move queued until this chat is idle.'
        : 'Already in that workspace.'
    )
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
        throw explainRenameRefusal(error, sessionId)
      })
    if (!result.result.applied) {
      throw new RuntimeClientError('invalid_argument', 'Not renamed: the name has no visible text.')
    }
    printResult(result, json, (value) => `Renamed chat to "${value.name}".`)
  }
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
