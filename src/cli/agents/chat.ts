import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { getRequiredWorktreeSelector } from '../workspace-selection/workspace-selector'
import {
  orcaChatMoveRefusalText,
  type OrcaChatMoveResult
} from '../../shared/agent-session/chat-move/orca-chat-move'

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
  'chat move': async ({ flags, client, cwd, json }) => {
    // A chat can't move itself: it is open while it runs this.
    const sessionId = getRequiredStringFlag(flags, 'session')
    const worktree = await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    const result = await client
      .call<OrcaChatMoveResult>('agentSession.move', { sessionId, worktree })
      .catch((error: unknown) => {
        throw explainRenameRefusal(error, sessionId)
      })
    const moved = result.result
    if (moved.outcome === 'refused') {
      throw new RuntimeClientError(
        'invalid_argument',
        `Not moved: ${orcaChatMoveRefusalText((_key, fallback) => fallback, moved.reason)}.`
      )
    }
    const message =
      moved.outcome === 'moved'
        ? `Moved chat to ${moved.workspaceId}.`
        : `The chat is already in ${moved.workspaceId}.`
    printResult(result, json, () => message)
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
      'This Orca host cannot rename or move chats from the CLI. Update Orca on that host, or check that it has chats turned on.'
    )
  }
  return error
}
