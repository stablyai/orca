import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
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
    const results: ChatCloseOutcome[] = []
    for (const sessionId of ids) {
      try {
        await client.call('agentSession.close', { sessionId })
        results.push({ sessionId, status: 'closed' })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        results.push(
          message === 'agent_session_identity_required'
            ? { sessionId, status: 'not found' }
            : { sessionId, status: 'refused', error: message }
        )
      }
    }
    if (json) {
      console.log(JSON.stringify({ results }, null, 2))
    } else {
      for (const r of results) {
        console.log(
          r.status === 'refused'
            ? `${r.sessionId}: refused (${r.error})`
            : `${r.sessionId}: ${r.status}`
        )
      }
    }
    if (results.some((r) => r.status !== 'closed')) {
      process.exitCode = 1
    }
  }
}

type ChatCloseOutcome =
  | { sessionId: string; status: 'closed' | 'not found' }
  | { sessionId: string; status: 'refused'; error: string }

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
