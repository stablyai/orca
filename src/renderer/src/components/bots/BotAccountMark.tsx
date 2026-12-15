// The Claude account a local Claude bot runs on, as a small mark after its name.
import { Pin, UserRound } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { getClaudeAccountOrganizationLabel } from '@/lib/provider-accounts/claude-account-label'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getManagedAccountDisplayName } from '../../../../shared/agent-accounts/managed-account-display-names'
import type { Bot } from '../../../../shared/bot-types'

export function BotAccountMark({ bot }: { bot: Bot }): React.JSX.Element | null {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  // Accounts are this machine's; another host's bot runs on that host's accounts.
  if (bot.agent !== 'claude' || (bot.hostId && bot.hostId !== 'local') || !settings) {
    return null
  }
  const pinned = Boolean(bot.claudeAccountId)
  const accountId = pinned
    ? bot.claudeAccountId
    : (settings.activeClaudeManagedAccountIdsByRuntime?.host ??
      settings.activeClaudeManagedAccountId)
  const account = (settings.claudeManagedAccounts ?? []).find((entry) => entry.id === accountId)
  // A personal plan's organization is named after its email; "Personal" says more.
  const personal = account?.organizationName?.endsWith("'s Organization")
  const name = account
    ? (getManagedAccountDisplayName(settings.managedAccountDisplayNames, 'claude', account.id) ??
      (personal ? t('bots.accountMark.personal', 'Personal') : null) ??
      getClaudeAccountOrganizationLabel(account, t) ??
      account.email)
    : accountId && accountId !== 'system'
      ? t('settings.bots.claudeAccountRemoved', 'Removed account')
      : t('settings.bots.claudeAccountSystem', 'System default')
  const line = pinned
    ? t('bots.accountMark.pinned', 'Claude account: {{name}} (pinned to this bot)', { name })
    : t('bots.accountMark.follows', 'Claude account: {{name}} (follows the selected account)', {
        name
      })
  const Icon = pinned ? Pin : UserRound
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={line}
          className="flex max-w-16 shrink-0 items-center gap-0.5 text-2xs text-muted-foreground"
        >
          <Icon className="size-2.5 shrink-0" aria-hidden />
          <span className="truncate">{name}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-72 break-words">
        {line}
      </TooltipContent>
    </Tooltip>
  )
}
