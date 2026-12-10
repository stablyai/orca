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
    if (flags.get('agent') === 'bot') {
      throw new RuntimeClientError(
        'invalid_argument',
        `--agent bot is for automations; use one of: ${BOT_AGENTS.join(', ')}.`
      )
    }
    if (flags.get('agent') === '') {
      throw new RuntimeClientError('invalid_argument', '--agent needs a value.')
    }
    const edit = getBotAgentSetupEdit(flags)
    if (edit?.kind !== 'set') {
      throw new RuntimeClientError('invalid_argument', 'Pass --agent, --model, --effort, or a mix.')
    }

    const bot = await findBot(client, selector)
    const switching = edit.agent !== undefined && edit.agent !== bot.agent
    if (edit.agent && !switching && !flags.has('model') && !flags.has('effort')) {
      const note = `${bot.name} already uses ${bot.agent}; nothing changed.`
      console.log(json ? JSON.stringify({ ok: true, result: { bot, note } }, null, 2) : note)
      return
    }
    const launch = applyBotAgentSetupEdit(bot, edit)?.launch
    if (
      (launch === undefined && !switching) ||
      (flags.has('model') && launch?.model !== flags.get('model')) ||
      (flags.has('effort') && launch?.options?.effort !== flags.get('effort'))
    ) {
      throw new RuntimeClientError('invalid_argument', 'Invalid launch choice')
    }

    const result = await callBots<{ bot: Bot; movedAutomations?: number }>(client, 'bots.update', {
      botId: bot.id,
      updates: { ...(switching ? { agent: edit.agent } : {}), launch }
    })
    printResult(result, json, ({ bot: updated, movedAutomations }) => {
      if (switching) {
        const moved = movedAutomations
          ? ` Moved ${movedAutomations} pinned automation${movedAutomations === 1 ? '' : 's'}.`
          : ''
        return `Agent: ${bot.agent} -> ${updated.agent}. Home Chat starts fresh on ${updated.agent} next time it opens.${moved}`
      }
      const model = updated.launch?.model ?? 'the default model'
      const effort = updated.launch?.options?.effort
      const effortNote = effort ? ` (effort ${effort})` : ''
      return `Updated ${updated.name} to use ${model}${effortNote}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
    })
  }
}
