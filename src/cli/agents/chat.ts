import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type {
  AgentChatCloseOutcome,
  AgentChatCloseResult
} from '../../shared/agent-conversations/agent-chat-close-contracts'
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
    const dryRun = flags.has('dry-run')
    const force = flags.has('force')
    // A paired route cannot tell the host who is calling, so the CLI guards its own chat's id.
    const own = client.isRemote && !force ? readInjectedAgentSessionId() : undefined
    const sendIds = ids.filter((id) => id !== own)
    if (sendIds.length === 0) {
      const results = ids.map(ownChatOutcome)
      console.log(
        json
          ? JSON.stringify({ ok: true, result: { results } }, null, 2)
          : results.map(formatCloseOutcome).join('\n')
      )
      process.exitCode = 1
      return
    }
    const response = await client
      .call<AgentChatCloseResult>('agent.closeChat', {
        ids: sendIds,
        ...(force ? { force: true } : {}),
        ...(dryRun ? { dryRun: true } : {})
      })
      .catch((error: unknown) => {
        throw explainCloseRefusal(error)
      })
    const answered = new Map(response.result.results.map((r) => [r.id, r]))
    const results = ids.map((id) => answered.get(id) ?? ownChatOutcome(id))
    response.result.results = results
    printResult(response, json, () => results.map(formatCloseOutcome).join('\n'))
    if (results.some((r) => !closeOutcomeIsAcceptable(r, dryRun))) {
      process.exitCode = 1
    }
  }
}

function ownChatOutcome(id: string): AgentChatCloseOutcome {
  return { id, status: 'refused', reason: 'own_chat' }
}

const SKIP_REASONS: Record<string, string> = {
  not_open: 'not open',
  tab_replaced: 'its tab was replaced while closing, so the new tab was left open; check the chat',
  working: 'working; pass --force to close it anyway',
  blocked: 'blocked on a question or approval; pass --force to close it anyway',
  waiting: 'waiting for a person; pass --force to close it anyway'
}

const REFUSE_REASONS: Record<string, string> = {
  not_a_chat: 'not a chat; only chats can be closed here',
  own_chat: 'this is the chat running this command; pass --force to close it'
}

function formatCloseOutcome(outcome: AgentChatCloseOutcome): string {
  const reason = outcome.reason ?? ''
  switch (outcome.status) {
    case 'closed':
      return `${outcome.id}: closed`
    case 'would_close':
      return `${outcome.id}: would close`
    case 'not_found':
      return `${outcome.id}: not found`
    case 'skipped':
      return `${outcome.id}: skipped (${SKIP_REASONS[reason] ?? outcome.message ?? reason})`
    case 'refused':
      return `${outcome.id}: refused (${REFUSE_REASONS[reason] ?? outcome.message ?? reason})`
  }
}

// A dry run exits 0 unless a real run would hit a not-found id or a refusal.
function closeOutcomeIsAcceptable(outcome: AgentChatCloseOutcome, dryRun: boolean): boolean {
  if (outcome.status === 'closed' || outcome.status === 'would_close') {
    return true
  }
  return dryRun && outcome.status === 'skipped'
}

function explainCloseRefusal(error: unknown): unknown {
  if (
    error instanceof RuntimeClientError &&
    (error.code === 'method_not_found' ||
      [error.code, error.message].includes('structured_agent_session_unsupported'))
  ) {
    return new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot close chats from the CLI. Update Orca on that host, or check that it has chats turned on.'
    )
  }
  return error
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
