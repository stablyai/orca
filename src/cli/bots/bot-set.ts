import type { Bot } from '../../shared/bot-types'
import { getRequiredStringFlag } from '../arguments/flags'
import { resolveBotClaudeAccount } from '../accounts/account-selection'
import { applyBotAgentSetupEdit, getBotAgentSetupEdit } from '../automations/automation-bot-create'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'

function readAccountFlag(flags: Map<string, string | boolean>): string | null | undefined {
  if (!flags.has('account')) {
    return undefined
  }
  const value = flags.get('account')
  if (typeof value !== 'string' || !value.trim()) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass --account <id|email|label|system|follow>.'
    )
  }
  return value.trim() === 'follow' ? null : value.trim()
}

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async (ctx) => {
    const { flags, client, json } = ctx
    const selector = getRequiredStringFlag(flags, 'bot')
    const edit = getBotAgentSetupEdit(flags)
    const accountQuery = readAccountFlag(flags)
    if (edit?.kind !== 'set' && accountQuery === undefined) {
      throw new RuntimeClientError('invalid_argument', 'Pass --model, --effort, --account or more.')
    }

    const bot = await findBot(client, selector)
    const updates: { launch?: Bot['launch']; claudeAccountId?: string | null } = {}
    if (edit?.kind === 'set') {
      const launch = applyBotAgentSetupEdit(bot, edit)?.launch
      if (
        !launch ||
        (flags.has('model') && launch.model !== flags.get('model')) ||
        (flags.has('effort') && launch.options?.effort !== flags.get('effort'))
      ) {
        throw new RuntimeClientError('invalid_argument', 'Invalid launch choice')
      }
      updates.launch = launch
    }
    if (accountQuery !== undefined) {
      updates.claudeAccountId =
        accountQuery === null ? null : await resolveBotClaudeAccount(ctx, accountQuery)
    }

    const result = await callBots<{ bot: Bot }>(client, 'bots.update', {
      botId: bot.id,
      updates
    })
    printResult(result, json, ({ bot: updated }) => {
      const lines: string[] = []
      if (updates.launch) {
        const model = updated.launch?.model ?? 'the default model'
        const effort = updated.launch?.options?.effort
        const effortNote = effort ? ` (effort ${effort})` : ''
        lines.push(
          `Updated ${updated.name} to use ${model}${effortNote}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
        )
      }
      if (accountQuery !== undefined) {
        const account = updated.claudeAccountId
        lines.push(
          account
            ? `${updated.name}'s Claude chats now run under ${account === 'system' ? 'the System default' : `account ${account}`}, whatever account is selected. Open chats switch on their next turn.`
            : `${updated.name}'s Claude chats now follow the selected account.`
        )
      }
      return lines.join('\n')
    })
  }
}
