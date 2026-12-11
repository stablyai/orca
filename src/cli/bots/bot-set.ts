import type { Bot } from '../../shared/bot-types'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import {
  BOT_ACCOUNT_PROVIDERS,
  BOT_ACCOUNT_PROVIDER_LABELS,
  type BotAccountProvider
} from '../../shared/bots/bot-accounts'
import { getManagedAccountInlineLabel } from '../../shared/agent-accounts/managed-account-display-names'
import { resolveSavedAccountId } from '../accounts/account-selection'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { applyBotAgentSetupEdit, getBotAgentSetupEdit } from '../automations/automation-bot-create'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'

/** `default` follows this computer's selected account again. */
const COMPUTER_ACCOUNT = 'default'

type AccountPick = { provider: BotAccountProvider; accountId: string | null; label: string | null }
type SavedAccount = { id: string; label: string; names: readonly (string | undefined)[] }

/** The saved accounts of `provider` on the bot's host that a host session can run on. */
async function savedAccounts(
  client: HandlerContext['client'],
  provider: BotAccountProvider
): Promise<SavedAccount[]> {
  if (provider === 'opencode') {
    const { result } =
      await client.call<Partial<Record<'opencode', ManagedDataAccountsState>>>('accounts.listData')
    return (result.opencode?.accounts ?? []).map((account) => ({
      id: account.id,
      label: account.label,
      names: [account.label]
    }))
  }
  const { result } = await client.call<{
    claude: ClaudeRateLimitAccountsState
    codex: CodexRateLimitAccountsState
  }>('accounts.list', { refreshUsage: false })
  // A bot's sessions are host children, which cannot use a login kept inside WSL.
  const accounts =
    provider === 'claude'
      ? result.claude.accounts.filter((account) => account.managedAuthRuntime !== 'wsl')
      : result.codex.accounts.filter((account) => account.managedHomeRuntime !== 'wsl')
  return accounts.map((account) => ({
    id: account.id,
    label: getManagedAccountInlineLabel(account),
    names: [account.email, account.displayName]
  }))
}

/** Each --<provider>-account given, as a saved account on the bot's host. */
async function readAccountPicks(
  client: HandlerContext['client'],
  flags: HandlerContext['flags']
): Promise<AccountPick[]> {
  const picks: AccountPick[] = []
  for (const provider of BOT_ACCOUNT_PROVIDERS) {
    const flag = `${provider}-account`
    if (!flags.has(flag)) {
      continue
    }
    const name = BOT_ACCOUNT_PROVIDER_LABELS[provider]
    const query = getOptionalStringFlag(flags, flag)?.trim()
    if (!query) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Use --${flag} <id|email|label|default> from \`orca account list --agent ${provider}\`.`
      )
    }
    if (query === COMPUTER_ACCOUNT) {
      picks.push({ provider, accountId: null, label: null })
      continue
    }
    const accounts = await savedAccounts(client, provider)
    const accountId = resolveSavedAccountId(name, accounts, query)
    const label = accounts.find((entry) => entry.id === accountId)?.label ?? accountId
    picks.push({ provider, accountId, label })
  }
  return picks
}

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    const edit = getBotAgentSetupEdit(flags)
    const picksAccount = BOT_ACCOUNT_PROVIDERS.some((provider) => flags.has(`${provider}-account`))
    if (edit?.kind !== 'set' && !picksAccount) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --model, --effort, --claude-account, --codex-account, --opencode-account or several of them.'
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
    const accounts = await readAccountPicks(client, flags)

    const result = await callBots<{ bot: Bot }>(client, 'bots.update', {
      botId: bot.id,
      updates: {
        ...(launch ? { launch } : {}),
        ...(accounts.length
          ? {
              accounts: Object.fromEntries(
                accounts.map((account) => [account.provider, account.accountId])
              )
            }
          : {})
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
      for (const account of accounts) {
        const name = BOT_ACCOUNT_PROVIDER_LABELS[account.provider]
        lines.push(
          account.accountId
            ? `${updated.name} now runs ${name} on its own account, ${account.label}, whatever account this computer has selected.${account.provider === 'opencode' ? ' Its new chats start on it; a chat keeps the account it started on.' : ' Running chats move to it on their next message.'}`
            : `${updated.name} follows this computer's selected ${name} account again.`
        )
      }
      return lines.join('\n')
    })
  }
}
