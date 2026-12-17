import { BOT_AGENTS, type Bot } from '../../shared/bot-types'
import { getRequiredStringFlag } from '../arguments/flags'
import { applyBotAgentSetupEdit, getBotAgentSetupEdit } from '../automations/automation-bot-create'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    // `--agent bot` means an automation's own bot; a bot has no such agent to switch to.
    if (flags.get('agent') === 'bot') {
      throw new RuntimeClientError(
        'invalid_argument',
        `--agent is one of: ${BOT_AGENTS.join(', ')}`
      )
    }
    const edit = getBotAgentSetupEdit(flags)
    if (edit?.kind !== 'set') {
      throw new RuntimeClientError('invalid_argument', 'Pass --agent, --model, --effort or a mix.')
    }

    const bot = await findBot(client, selector)
    // Another agent starts from its own defaults, as switching it in Bot Settings does.
    const setup = applyBotAgentSetupEdit(bot, edit)
    const launch = setup?.launch
    if (
      !setup ||
      (flags.has('model') && launch?.model !== flags.get('model')) ||
      (flags.has('effort') && launch?.options?.effort !== flags.get('effort'))
    ) {
      throw new RuntimeClientError('invalid_argument', 'Invalid launch choice')
    }

    const result = await callBots<{ bot: Bot }>(client, 'bots.update', {
      botId: bot.id,
      updates: { ...(edit.agent ? { agent: setup.agent } : {}), launch: launch ?? null }
    })
    printResult(result, json, ({ bot: updated }) => {
      const model = updated.launch?.model ?? 'the default model'
      const effort = updated.launch?.options?.effort
      const effortNote = effort ? ` (effort ${effort})` : ''
      const message = `Updated ${updated.name} to use ${model}${effortNote}`
      return updated.agent === bot.agent
        ? `${message}.`
        : `${message} on ${updated.agent}. The owner’s Home Chat follows on its next turn unless you choose another agent in the chat. Existing side chats keep their agent.`
    })
  }
}
