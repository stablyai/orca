import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { botItemAskOption } from '../bots/bot-item-ask-flags'
import {
  resolveCoordinatorTerminalHandle,
  throwNoActiveSenderTerminal
} from '../orchestration/identity/terminal-identity'

export const QUESTION_HANDLERS: Record<string, CommandHandler> = {
  'question add': async ({ flags, client, json }) => {
    const prompt = getRequiredStringFlag(flags, 'title')
    const context = getOptionalStringFlag(flags, 'context')
    const options = getRepeatedStringFlag(flags, 'option').map(botItemAskOption)
    // The host's ask schema refuses a number past the last option.
    const recommended = getOptionalPositiveIntegerFlag(flags, 'recommended')
    const terminal =
      (await resolveCoordinatorTerminalHandle(flags, client)) ?? throwNoActiveSenderTerminal()
    const question = {
      prompt,
      options,
      ...(recommended !== undefined ? { recommended: recommended - 1 } : {})
    }
    const result = await client.call('agentQuestions.add', {
      terminal,
      ask: { ...(context ? { context } : {}), questions: [question] }
    })
    printResult(result, json, () => 'Your question is in Activity on this computer.')
  }
}
