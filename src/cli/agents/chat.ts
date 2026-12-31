import { randomUUID } from 'node:crypto'
import type { SetAgentResult } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-set-agent-params'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '#shared/agent-session/identity/orca-session-address'
import { readInjectedAgentSessionId } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'

function chatId(raw: string): string {
  const reference = normalizeAgentReference(raw)
  return parseOrcaSessionAddress(reference) ?? reference
}

export const CHAT_HANDLERS: Record<string, CommandHandler> = {
  'chat set-agent': async ({ flags, client, json }) => {
    if (client.isRemote) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Run chat set-agent on the chat host with --environment local.'
      )
    }
    const sessionId = chatId(
      getRequiredStringFlag(flags, 'session')
        .trim()
        .replace(/^chat:/, '')
    )
    if (!isOrcaSessionId(sessionId)) {
      throw new RuntimeClientError('invalid_argument', 'Expected a chat session ID for --session.')
    }
    const result = await client
      .call<SetAgentResult>(
        'agentSession.setAgent',
        {
          sessionId,
          agent: getRequiredStringFlag(flags, 'agent'),
          model: getRequiredStringFlag(flags, 'model'),
          effort: getPresentNonBlankStringFlag(flags, 'effort'),
          updateBotDefault: flags.get('update-bot-default') === true,
          operationId: randomUUID()
        },
        { timeoutMs: 30000 }
      )
      .catch((error: unknown) => {
        if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
          throw new RuntimeClientError('incompatible_runtime', 'Update Orca to use chat set-agent.')
        }
        throw error
      })
    printResult(result, json, ({ status, current, botDefault }) =>
      [
        status,
        current.agent,
        current.model,
        current.effort,
        botDefault === 'unchanged' ? '' : `(bot default ${botDefault})`
      ]
        .filter(Boolean)
        .join(' ')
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
    const sessionId = chatId(rawSessionId)
    const result = await client
      .call('agentSession.rename', { sessionId, name })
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
    isMethodMissing(error, HOSTS_BEFORE.v1_4_241)
  ) {
    return new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot rename chats from the CLI. Update Orca on that host, or check that it has chats turned on.'
    )
  }
  return error
}
