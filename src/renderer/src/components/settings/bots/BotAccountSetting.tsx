// A bot's own account for its agent: its sessions launch on it instead of the computer's selected account.
import { useContext, useEffect, useState } from 'react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import {
  SettingsControlsOffContext,
  SettingsInsetGroup
} from '@/components/bots/settings-view/BotSettingsRows'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { getManagedAccountInlineLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState,
  ManagedDataAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import type { Bot } from '../../../../../shared/bot-types'
import {
  BOT_ACCOUNT_PROVIDER_LABELS,
  botAccountProviderOfAgent,
  type BotAccountProvider
} from '../../../../../shared/bots/bot-accounts'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'

type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

const COMPUTER_ACCOUNT = 'computer'

type SavedAccount = { id: string; label: string }

async function readSavedAccounts(
  hostId: Bot['hostId'],
  provider: BotAccountProvider
): Promise<SavedAccount[]> {
  if (provider === 'opencode') {
    const data = await callBotRpc<Partial<Record<'opencode', ManagedDataAccountsState>>>(
      { hostId },
      'accounts.listData'
    )
    return (data.opencode?.accounts ?? []).map(({ id, label }) => ({ id, label }))
  }
  const { claude, codex } = await callBotRpc<{
    claude: ClaudeRateLimitAccountsState
    codex: CodexRateLimitAccountsState
  }>({ hostId }, 'accounts.list', { refreshUsage: false })
  // A bot's sessions are host children, which cannot use a login kept inside WSL.
  const accounts =
    provider === 'claude'
      ? claude.accounts.filter((account) => account.managedAuthRuntime !== 'wsl')
      : codex.accounts.filter((account) => account.managedHomeRuntime !== 'wsl')
  return accounts.map((account) => ({
    id: account.id,
    label: getManagedAccountInlineLabel(account)
  }))
}

/** The saved host accounts on the bot's own computer; undefined until read, or when it cannot be. */
function useBotHostAccounts(
  hostId: Bot['hostId'],
  provider: BotAccountProvider | null
): readonly SavedAccount[] | undefined {
  const [answer, setAnswer] = useState<{ scope: string; accounts: readonly SavedAccount[] }>()
  const scope = `${hostId}\u0000${provider}`
  // An account removed elsewhere while this page stays open shows once the window is back.
  const [reads, setReads] = useState(0)
  useEffect(() => {
    const reread = (): void => setReads((count) => count + 1)
    window.addEventListener('focus', reread)
    return () => window.removeEventListener('focus', reread)
  }, [])
  useEffect(() => {
    if (!provider) {
      return
    }
    let current = true
    void readSavedAccounts(hostId, provider)
      .then((accounts) => {
        if (current) {
          setAnswer({ scope, accounts })
        }
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [hostId, provider, scope, reads])
  return answer?.scope === scope ? answer.accounts : undefined
}

/** Shown for a bot whose agent has saved accounts on its computer, or while the bot still names one. */
export function BotAccountSetting({
  bot,
  update
}: {
  bot: Bot
  update: Update
}): React.JSX.Element | null {
  const t = useTranslate()
  const controlsOff = useContext(SettingsControlsOffContext)
  const provider = botAccountProviderOfAgent(bot.agent)
  const accounts = useBotHostAccounts(bot.hostId, provider)
  const own = provider ? bot.accounts?.[provider] : undefined
  if (!provider || !accounts || (accounts.length === 0 && !own)) {
    return null
  }
  const removed = own !== undefined && !accounts.some((account) => account.id === own)
  const title = t('settings.bots.account', '{{provider}} account', {
    provider: BOT_ACCOUNT_PROVIDER_LABELS[provider]
  })
  return (
    <SettingsInsetGroup>
      <div className="flex flex-col gap-2 px-3 py-2.5">
        <div className="min-w-0 text-[13px]">
          <div className="font-medium leading-[18px]">{title}</div>
          <p className="text-xs leading-4 text-muted-foreground">
            {provider === 'opencode'
              ? t(
                  'settings.bots.accountDescriptionNewChats',
                  'The account this bot’s chats, automations and workers run on. New chats start on it; a chat keeps the account it started on.'
                )
              : t(
                  'settings.bots.accountDescription',
                  'The account this bot’s chats, automations and workers run on. Running chats move to it on their next message.'
                )}
          </p>
        </div>
        <Select
          value={own && !removed ? own : COMPUTER_ACCOUNT}
          disabled={controlsOff}
          onValueChange={(value) =>
            void update({ accounts: { [provider]: value === COMPUTER_ACCOUNT ? null : value } })
          }
        >
          <SelectTrigger size="sm" className="w-full" aria-label={title}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={COMPUTER_ACCOUNT}>
              {t('settings.bots.accountComputer', 'This computer’s selected account')}
            </SelectItem>
            {accounts.map((account) => (
              <SelectItem key={account.id} value={account.id}>
                {account.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {removed ? (
          <p
            role="status"
            className="flex items-start gap-1.5 text-xs leading-4 text-muted-foreground"
          >
            <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-status-warning" />
            <span>
              {t(
                'settings.bots.accountRemoved',
                'The account {{name}} was set to use is no longer saved on this computer, so it runs on this computer’s selected account. Pick another account to change that.',
                { name: bot.name }
              )}
            </span>
          </p>
        ) : null}
      </div>
    </SettingsInsetGroup>
  )
}
