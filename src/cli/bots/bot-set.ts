import type { Bot } from '../../shared/bot-types'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { applyBotAgentSetupEdit, getBotAgentSetupEdit } from '../automations/automation-bot-create'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveClaudeAccountId } from '../accounts/account-selection'
import { callBots, findBot } from './bot'

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    const edit = getBotAgentSetupEdit(flags)
    const accountQuery = getOptionalStringFlag(flags, 'claude-account')
    if (flags.has('claude-account') && !accountQuery) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Missing --claude-account <id|email|label|none>'
      )
    }
    // An empty --model or --effort parses as no launch edit; refuse it rather than write the account alone.
    const emptyLaunchChoice = edit === undefined && (flags.has('model') || flags.has('effort'))
    if (
      emptyLaunchChoice ||
      (edit === undefined ? accountQuery === undefined : edit.kind !== 'set')
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --model, --effort, --claude-account or any of them together.'
      )
    }

    const bot = await findBot(client, selector)
    const launch = edit ? applyBotAgentSetupEdit(bot, edit)?.launch : undefined
    if (
      edit &&
      (!launch ||
        (flags.has('model') && launch.model !== flags.get('model')) ||
        (flags.has('effort') && launch.options?.effort !== flags.get('effort')))
    ) {
      throw new RuntimeClientError('invalid_argument', 'Invalid launch choice')
    }
    const claudeAccountId =
      accountQuery === undefined
        ? undefined
        : accountQuery.toLowerCase() === 'none'
          ? null
          : await resolveClaudeAccountId(client, accountQuery)

    const result = await callBots<{ bot: Bot }>(client, 'bots.update', {
      botId: bot.id,
      updates: {
        ...(launch ? { launch } : {}),
        ...(claudeAccountId !== undefined ? { claudeAccountId } : {})
      }
    })
    printResult(result, json, ({ bot: updated }) =>
      [
        launch ? launchLine(updated) : null,
        claudeAccountId === undefined ? null : accountLine(bot, claudeAccountId, accountQuery)
      ]
        .filter((line) => line !== null)
        .join(' ')
    )
  }
}

function launchLine(updated: Bot): string {
  const model = updated.launch?.model ?? 'the default model'
  const effort = updated.launch?.options?.effort
  const effortNote = effort ? ` (effort ${effort})` : ''
  return `Updated ${updated.name} to use ${model}${effortNote}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
}

function accountLine(updated: Bot, claudeAccountId: string | null, query?: string): string {
  return claudeAccountId
    ? `${updated.name}'s chats now run on Claude account ${query}, whatever this computer selects, except a WSL chat; a chat started with --account keeps that account. Its other running chats move to it on their next message once any work in progress has finished; a chat whose history that account cannot read refuses to continue, so start a new chat there.`
    : `${updated.name}'s chats follow this computer's Claude account selection again; a chat started with --account keeps that account.`
}
