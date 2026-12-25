import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { ClaudeIcon } from '@/components/status-bar/accounts/provider-icons'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  claudeAccountName,
  hostClaudeAccounts
} from '@/components/settings/repository/claude-account/claude-account-binding-options'
import type { ClaudeManagedAccount } from '../../../../../../shared/agent-accounts/managed-account-types'
import type { ManagedAccountDisplayNames } from '../../../../../../shared/agent-accounts/managed-account-display-names'

export type ClaudeAccountNames = {
  accounts: readonly ClaudeManagedAccount[]
  names: ManagedAccountDisplayNames | null | undefined
}

export function claudeAccountLabel(
  accountId: string | null,
  { accounts, names }: ClaudeAccountNames,
  t: Translate
): string {
  if (accountId === null) {
    return t('auto.components.status.bar.StatusBar.c676918adc', 'System default')
  }
  const account = accounts.find((candidate) => candidate.id === accountId)
  return account
    ? claudeAccountName(account, names)
    : t('auto.components.settings.RepositoryClaudeAccountSection.missingAccount', 'Removed account')
}

export function NativeChatClaudeAccountLabel({
  accountId,
  textClassName
}: {
  accountId: string | null
  textClassName: string
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const names: ClaudeAccountNames = {
    accounts: hostClaudeAccounts(settings),
    names: settings?.managedAccountDisplayNames
  }
  const account = accountId ? names.accounts.find((candidate) => candidate.id === accountId) : null
  const label = claudeAccountLabel(accountId, names, t)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex min-w-0 items-center gap-1" data-native-chat-claude-account="">
          <ClaudeIcon size={12} className="shrink-0" />
          <span className={textClassName}>{label}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {t(
          'components.native-chat.claudeAccountChip.tooltip',
          'Claude account this chat runs on: {{account}}',
          { account: account?.email ?? label }
        )}
        <br />
        {t(
          'components.native-chat.claudeAccountChip.fixedTooltip',
          'This chat cannot take an account of its own here. It follows the selection in the status bar.'
        )}
      </TooltipContent>
    </Tooltip>
  )
}
