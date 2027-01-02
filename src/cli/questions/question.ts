import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getPresentNonBlankRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { botItemAskOption } from '../bots/bot-item-ask-flags'
import { resolveCoordinatorTerminalHandle } from '../orchestration/identity/terminal-identity'
import { RuntimeClientError } from '../runtime/connection/types'
import { getClientErrorCode } from '../runtime/connection/client-error-code'
import type { RuntimeClient } from '../runtime/client'
import {
  readInjectedAgentSessionId,
  readInjectedBotToken
} from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { hasStructuredSessionMarker } from '#shared/agent-launch/environment/structured-session-marker'
import { wasForeignTerminalHandleDropped } from '../runtime/connection/runtime-source-fence'

export const QUESTION_HANDLERS: Record<string, CommandHandler> = {
  'question add': async ({ flags, client, json }) => {
    const prompt = getRequiredStringFlag(flags, 'title')
    const context = getOptionalStringFlag(flags, 'context')
    const options = getPresentNonBlankRepeatedStringFlag(flags, 'option').map(botItemAskOption)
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
  const inChat = readInjectedAgentSessionId() !== undefined
  if (!inChat) {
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
  throw new RuntimeClientError('no_active_sender_terminal', noAskingTerminalText(inChat))
}

function noAskingTerminalText(inChat: boolean): string {
  const terminalOnly = 'orca question add works only from a live Orca terminal'
  if (inChat || (hasStructuredSessionMarker() && !process.env.ORCA_TERMINAL_HANDLE)) {
    return readInjectedBotToken()
      ? `${terminalOnly}. A bot asks its owner with \`orca bot item set <id> --status needs-you --ask '<question>'\` instead.`
      : `${terminalOnly}, and an Orca chat is not one.`
  }
  if (wasForeignTerminalHandleDropped()) {
    return (
      'This terminal was opened by a different Orca than the one this command reached (for example, ' +
      'a WSL shell started from a Windows Orca pane), so its terminal handle means nothing here. ' +
      `${terminalOnly}: run it from a terminal of the Orca you want to reach.`
    )
  }
  // Codex sets CODEX_THREAD_ID after the env filter that can drop Orca identity (#25775).
  if (process.env.CODEX_THREAD_ID && !process.env.ORCA_TERMINAL_HANDLE) {
    return (
      'Codex ran this command without ORCA_TERMINAL_HANDLE. If Codex was started in an Orca ' +
      'terminal, its shell_environment_policy removed it, and relaunching the same way will not ' +
      'restore it. Start Codex by typing `codex` in an Orca terminal, or set inherit = "all" with ' +
      'include_only listing the variables to keep plus "ORCA_*".'
    )
  }
  return `${terminalOnly}, and this command has none: ORCA_TERMINAL_HANDLE is missing or no longer names a live pane.`
}
