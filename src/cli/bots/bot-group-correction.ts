import {
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV,
  readInjectedAgentSessionId
} from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

export const BOT_GROUP_CORRECTION_HANDLERS: Record<string, CommandHandler> = {
  'bot group correct': async ({ flags, client, json }) => {
    const sessionId = readInjectedAgentSessionId()
    const sessionProof =
      process.env[ORCA_AGENT_SESSION_TOOL_TOKEN_ENV] ??
      process.env[ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]
    if (!sessionId || !sessionProof) {
      throw new RuntimeClientError('invalid_argument', 'Run this command from the bot group turn.')
    }
    const result = await client.call<{
      kind: 'clarify' | 'move' | 'split' | 'takeover'
      question?: string
    }>('bots.groups.correct', {
      sessionId,
      sessionProof,
      ownerMessageId: getRequiredStringFlag(flags, 'message')
    })
    printResult(result, json, (value) => value.question ?? JSON.stringify(value, null, 2))
  }
}
