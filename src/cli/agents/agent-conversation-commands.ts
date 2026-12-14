import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import type { AgentConversationCommandResult } from '../../shared/agent-conversations/agent-conversation-contracts'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'

/** `orca agent clear` and `orca agent compact`: a chat's own /clear or /compact, by its ID. */
export const AGENT_CONVERSATION_COMMAND_HANDLERS: Record<string, CommandHandler> = {
  'agent clear': (input) => runCommand('clear', input),
  'agent compact': (input) => runCommand('compact', input)
}

async function runCommand(
  command: 'clear' | 'compact',
  { flags, client, json }: Parameters<CommandHandler>[0]
): Promise<void> {
  const response = await client
    .call<AgentConversationCommandResult>(`agent.${command}`, {
      id: normalizeAgentReference(getRequiredStringFlag(flags, 'id'))
    })
    .catch((error: unknown) => {
      throw methodMissing(error, client, command)
    })
  const result = response.result
  if (result.status === 'refused') {
    throw new RuntimeClientError(result.code, result.message)
  }
  printResult(response, json, () => {
    const done = result
    const id = `${ORCA_SESSION_ADDRESS_PREFIX}${done.orcaSessionId}`
    switch (done.state) {
      case 'completed':
        return `Cleared ${id}.`
      case 'started':
        return `Started compacting ${id}; it finishes in the chat.`
      case 'queued':
        return `Queued /compact for ${id}; it runs after the current turn.`
      case 'unknown':
        return `Orca took the /${command} for ${id} but can't confirm it ran yet; check with \`orca agent read\`.`
    }
  })
}

/** A host that predates the verb, named so the user knows which Orca to update. */
function methodMissing(error: unknown, client: RuntimeClient, command: string): unknown {
  return error instanceof RuntimeClientError && error.code === 'method_not_found'
    ? new RuntimeClientError(
        'incompatible_runtime',
        `This Orca host doesn't have \`orca agent ${command}\` yet. Update Orca on ${client.environmentSelector ?? 'this computer'}.`
      )
    : error
}
