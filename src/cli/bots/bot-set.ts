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
    const resuming =
      edit.agent !== undefined && !switching && (bot.migratingAutomationsFrom?.length ?? 0) > 0
    if (edit.agent && !switching && !resuming && !flags.has('model') && !flags.has('effort')) {
      const note = `${bot.name} already uses ${bot.agent}; nothing changed.`
      console.log(json ? JSON.stringify({ ok: true, result: { bot, note } }, null, 2) : note)
      return
    }
    const launch = applyBotAgentSetupEdit(bot, edit)?.launch
    if (
      (launch === undefined && !switching && !resuming) ||
      (flags.has('model') && launch?.model !== flags.get('model')) ||
      (flags.has('effort') && launch?.options?.effort !== flags.get('effort'))
    ) {
      throw new RuntimeClientError('invalid_argument', 'Invalid launch choice')
    }

    const result = await callBots<{
      bot: Bot
      movedAutomations?: number
      failedAutomations?: number
    }>(client, 'bots.update', {
      botId: bot.id,
      updates: {
        ...(switching || resuming ? { agent: edit.agent } : {}),
        ...(launch !== undefined ? { launch } : {})
      }
    })
    printResult(result, json, ({ bot: updated, movedAutomations, failedAutomations }) => {
      const moved = movedAutomations
        ? ` Moved ${movedAutomations} pinned automation${movedAutomations === 1 ? '' : 's'}.`
        : ''
      const failed = failedAutomations
        ? ` ${failedAutomations} automation${failedAutomations === 1 ? '' : 's'} could not move; rerun the command to finish.`
        : ''
      if (switching) {
        return `Agent: ${bot.agent} -> ${updated.agent}. Home Chat starts fresh on ${updated.agent} next time it opens.${moved}${failed}`
      }
      if (resuming && !flags.has('model') && !flags.has('effort')) {
        if (failedAutomations) {
          return `${updated.name} uses ${updated.agent}.${moved}${failed}`
        }
        return movedAutomations
          ? `Finished moving ${movedAutomations} pinned automation${movedAutomations === 1 ? '' : 's'} to ${updated.agent}.`
          : `${updated.name} already uses ${updated.agent}; all automations are up to date.`
      }
      const model = updated.launch?.model ?? 'the default model'
      const effort = updated.launch?.options?.effort
      const effortNote = effort ? ` (effort ${effort})` : ''
      return `Updated ${updated.name} to use ${model}${effortNote}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.${moved}${failed}`
    })
  }
}
