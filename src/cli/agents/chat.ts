import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getBooleanFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { readInjectedAgentSessionId } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'

export type ChatForkSplit = 'right' | 'down'

export function parseChatForkSplit(value: string | undefined): ChatForkSplit | undefined {
  if (value === undefined) {
    return undefined
  }
  const normalized = value.trim().toLowerCase()
  if (normalized === 'right' || normalized === 'down') {
    return normalized
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `Invalid --split value "${value}". Use "right" or "down".`
  )
}

function resolveChatSessionId(flags: Record<string, unknown>, client: RuntimeClient): string {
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

export const CHAT_HANDLERS: Record<string, CommandHandler> = {
  'chat rename': async ({ flags, client, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    const sessionId = resolveChatSessionId(flags, client)
    const result = await client
      .call('agentSession.rename', { sessionId, name })
      .catch((error: unknown) => {
        throw explainRenameRefusal(error, sessionId)
      })
    if (!result.result.applied) {
      throw new RuntimeClientError('invalid_argument', 'Not renamed: the name has no visible text.')
    }
    printResult(result, json, (value) => `Renamed chat to "${value.name}".`)
  },
  'chat fork': async ({ flags, client, json }) => {
    const sessionId = resolveChatSessionId(flags, client)
    const split = parseChatForkSplit(getPresentNonBlankStringFlag(flags, 'split'))
    const name = getPresentNonBlankStringFlag(flags, 'name')
    const prompt = getPresentNonBlankStringFlag(flags, 'prompt')
    const focus = getBooleanFlag(flags, 'focus')
    const result = await client
      .call('agentSession.fork', {
        sessionId,
        ...(split ? { split } : {}),
        ...(name ? { name } : {}),
        ...(prompt ? { prompt } : {}),
        ...(focus ? { focus: true } : {})
      })
      .catch((error: unknown) => {
        throw explainForkRefusal(error, sessionId)
      })
    printResult(result, json, (value) => value.sessionId)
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
    isMethodMissing(error, HOSTS_BEFORE.v1_4_241)
  ) {
    return new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot rename chats from the CLI. Update Orca on that host, or check that it has chats turned on.'
    )
  }
  return error
}

function explainForkRefusal(error: unknown, sessionId: string): unknown {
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
    error.message.includes('method_not_found') ||
    error.message.includes('unknown method')
  ) {
    return new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot fork chats from the CLI. Update Orca on that host, or check that it has chats turned on.'
    )
  }
  return error
}
