// A Claude bot's account: follow the host selection, or always run under one saved account.
import { toast } from 'sonner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { SettingsInsetGroup } from '@/components/bots/settings-view/BotSettingsRows'
import { botErrorMessage } from '@/components/bots/bot-presentation'
import { useTranslate } from '@/i18n/use-translate'
import { getClaudeAccountOrganizationLabel } from '@/lib/provider-accounts/claude-account-label'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getManagedAccountDisplayName } from '../../../../../shared/agent-accounts/managed-account-display-names'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'

type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

const FOLLOW = 'follow'
const SYSTEM = 'system'

export function BotClaudeAccountSettings({
  bot,
  update
}: {
  bot: Bot
  update: Update
}): React.JSX.Element | null {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  if (bot.agent !== 'claude') {
    return null
  }
  const accounts = (settings?.claudeManagedAccounts ?? []).filter(
    (account) => account.managedAuthRuntime !== 'wsl'
  )
  const value = bot.claudeAccountId ?? FOLLOW
  const missing =
    value !== FOLLOW && value !== SYSTEM && !accounts.some((account) => account.id === value)
  const labelOf = (account: (typeof accounts)[number]): string => {
    const name = getManagedAccountDisplayName(
      settings?.managedAccountDisplayNames,
      'claude',
      account.id
    )
    const organization = getClaudeAccountOrganizationLabel(account, t)
    return [name ?? account.email, organization].filter(Boolean).join(' · ')
  }
  const change = (next: string): void => {
    void update({ claudeAccountId: next === FOLLOW ? null : next }).catch((error: unknown) =>
      toast.error(botErrorMessage(error))
    )
  }
  return (
    <SettingsInsetGroup>
      <div className="flex flex-col gap-2 px-3 py-2.5">
        <div className="min-w-0 text-[13px]">
          <div className="font-medium leading-[18px]">
            {t('settings.bots.claudeAccount', 'Claude account')}
          </div>
          <p className="text-xs leading-4 text-muted-foreground">
            {missing
              ? t(
                  'settings.bots.claudeAccountMissing',
                  'This account is no longer in Orca, so the bot can’t start. Pick another one.'
                )
              : t(
                  'settings.bots.claudeAccountDescription',
                  'Keep this bot on one account, whatever account is selected. Open chats switch on their next message.'
                )}
          </p>
        </div>
        <Select value={value} onValueChange={change}>
          <SelectTrigger
            size="sm"
            className="min-w-[220px] max-w-full"
            aria-label={t('settings.bots.claudeAccount', 'Claude account')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            <SelectItem value={FOLLOW}>
              {t('settings.bots.claudeAccountFollow', 'Follow the selected account')}
            </SelectItem>
            <SelectItem value={SYSTEM}>
              {t('settings.bots.claudeAccountSystem', 'System default')}
            </SelectItem>
            {accounts.map((account) => (
              <SelectItem key={account.id} value={account.id}>
                {labelOf(account)}
              </SelectItem>
            ))}
            {missing ? (
              <SelectItem value={value} disabled>
                {t('settings.bots.claudeAccountRemoved', 'Removed account')}
              </SelectItem>
            ) : null}
          </SelectContent>
        </Select>
      </div>
    </SettingsInsetGroup>
  )
}
