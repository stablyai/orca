import { UserRound } from 'lucide-react'
import {
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  ACCOUNT_PIN_SETTING,
  pinnableHostAccounts,
  type PinnableAgent
} from '../../../../../../shared/worktree-account-pin-settings'

const FOLLOW_SELECTION = ''

/** Worker accounts (#9496): the agent launched in this worktree runs on its own account, not the selection. */
export function WorktreeAgentAccountSubMenu({
  agent,
  worktreeId,
  disabled
}: {
  agent: PinnableAgent
  worktreeId: string
  disabled: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const accounts = settings ? pinnableHostAccounts(settings, agent) : []
  if (!settings || accounts.length === 0) {
    return null
  }
  const pins = settings[ACCOUNT_PIN_SETTING[agent]] ?? {}
  const choose = (accountId: string): void => {
    const others = Object.fromEntries(Object.entries(pins).filter(([id]) => id !== worktreeId))
    void appStoreActions.updateSettings({
      [ACCOUNT_PIN_SETTING[agent]]: accountId ? { ...others, [worktreeId]: accountId } : others
    })
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={disabled}>
        <UserRound className="size-3.5" />
        {agent === 'claude'
          ? t('accounts.worktreeAccount.claudeSubmenu', 'Claude Account')
          : t('accounts.worktreeAccount.codexSubmenu', 'Codex Account')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup value={pins[worktreeId] ?? FOLLOW_SELECTION} onValueChange={choose}>
          <DropdownMenuRadioItem value={FOLLOW_SELECTION} disabled={disabled}>
            {t('accounts.worktreeAccount.followSelection', 'Follow selected account')}
          </DropdownMenuRadioItem>
          {accounts.map((account) => (
            <DropdownMenuRadioItem
              key={account.id}
              value={account.id}
              textValue={account.email}
              disabled={disabled}
            >
              <span className="max-w-48 truncate">{account.email}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
