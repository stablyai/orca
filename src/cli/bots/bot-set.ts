import type { Bot } from '../../shared/bot-types'
import type { ClaudeRateLimitAccountsState } from '../../shared/agent-accounts/managed-account-types'
import {
  getManagedAccountInlineLabel,
  getManagedAccountLookupNames
} from '../../shared/agent-accounts/managed-account-display-names'
import { resolveSavedAccountId } from '../accounts/account-selection'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { applyBotAgentSetupEdit, getBotAgentSetupEdit } from '../automations/automation-bot-create'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'

/** `default` follows this computer's selected account again. */
const COMPUTER_ACCOUNT = 'default'

type AccountPick = { accountId: string | null; label: string | null }

/** --claude-account as a saved account on the bot's host; undefined when the flag is absent. */
async function readClaudeAccountPick(
  client: HandlerContext['client'],
  flags: HandlerContext['flags']
): Promise<AccountPick | undefined> {
  if (!flags.has('claude-account')) {
    return undefined
  }
  const query = getOptionalStringFlag(flags, 'claude-account')?.trim()
  if (!query) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use --claude-account <id|email|label|default> from `orca account list --agent claude`.'
    )
  }
  if (query === COMPUTER_ACCOUNT) {
    return { accountId: null, label: null }
  }
  const { result } = await client.call<{ claude: ClaudeRateLimitAccountsState }>('accounts.list', {
    refreshUsage: false
  })
  // A bot's sessions are host children, which cannot use a login kept inside WSL.
  const accounts = result.claude.accounts.filter((account) => account.managedAuthRuntime !== 'wsl')
  const accountId = resolveSavedAccountId('Claude', getManagedAccountLookupNames(accounts), query)
  const account = accounts.find((entry) => entry.id === accountId)
  return { accountId, label: account ? getManagedAccountInlineLabel(account) : accountId }
}

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    const edit = getBotAgentSetupEdit(flags)
    const picksAccount = flags.has('claude-account')
    if (edit?.kind !== 'set' && !picksAccount) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --model, --effort, --claude-account or several of them.'
      )
    }

    const bot = await findBot(client, selector)
    const launch = edit?.kind === 'set' ? applyBotAgentSetupEdit(bot, edit)?.launch : undefined
    if (
      edit?.kind === 'set' &&
      (!launch ||
        (flags.has('model') && launch.model !== flags.get('model')) ||
        (flags.has('effort') && launch.options?.effort !== flags.get('effort')))
    ) {
      throw new RuntimeClientError('invalid_argument', 'Invalid launch choice')
    }
    const account = await readClaudeAccountPick(client, flags)

    const result = await callBots<{ bot: Bot }>(client, 'bots.update', {
      botId: bot.id,
      updates: {
        ...(launch ? { launch } : {}),
        ...(account ? { accounts: { claude: account.accountId } } : {})
      }
    })
    printResult(result, json, ({ bot: updated }) => {
      const lines: string[] = []
      if (launch) {
        const model = updated.launch?.model ?? 'the default model'
        const effort = updated.launch?.options?.effort
        const effortNote = effort ? ` (effort ${effort})` : ''
        lines.push(
          `Updated ${updated.name} to use ${model}${effortNote}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
        )
      }
      if (account) {
        lines.push(
          account.accountId
            ? `${updated.name} now runs on its own Claude account, ${account.label}, whatever account this computer has selected. Running chats move to it on their next message.`
            : `${updated.name} follows this computer's selected Claude account again.`
        )
      }
      return lines.join('\n')
    })
  }
}
