import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { botItemAskOption } from '../bots/bot-item-ask-flags'
import { resolveCoordinatorTerminalHandle } from '../orchestration/identity/terminal-identity'
import { RuntimeClientError } from '../runtime/connection/types'
import { getClientErrorCode } from '../runtime/connection/client-error-code'
import type { RuntimeClient } from '../runtime/client'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

export const QUESTION_HANDLERS: Record<string, CommandHandler> = {
  'question add': async ({ flags, client, json }) => {
    const prompt = getRequiredStringFlag(flags, 'title')
    const context = getOptionalStringFlag(flags, 'context')
    const options = getRepeatedStringFlag(flags, 'option').map(botItemAskOption)
    // The host's ask schema refuses a number past the last option.
    const recommended = getOptionalPositiveIntegerFlag(flags, 'recommended')
    const terminal = await askingTerminal(flags, client)
    const question = {
      prompt,
      options,
      ...(recommended !== undefined ? { recommended: recommended - 1 } : {})
    }
    const result = await client.call('agentQuestions.add', {
      terminal,
      ask: { ...(context ? { context } : {}), questions: [question] }
    })
    printResult(result, json, () => "Your question is in Orca's Activity on this host.")
  }
}

// The orchestration errors suggest --from, which this command does not take.
async function askingTerminal(
  flags: Map<string, string | boolean>,
  client: RuntimeClient
): Promise<string> {
  if (!readInjectedAgentSessionId()) {
    try {
      const handle = await resolveCoordinatorTerminalHandle(flags, client)
      if (handle) {
        return handle
      }
    } catch (err) {
      if (getClientErrorCode(err) !== 'no_active_sender_terminal') {
        throw err
      }
    }
  }
  throw new RuntimeClientError(
    'no_active_sender_terminal',
    'orca question add works only from a live Orca terminal, and this command has none: ' +
      'ORCA_TERMINAL_HANDLE is missing or no longer names a live pane. In an Orca bot chat, ask ' +
      "with `orca bot item set <id> --status needs-you --ask '<question>'` instead."
  )
}
