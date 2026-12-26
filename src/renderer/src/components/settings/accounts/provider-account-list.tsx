import { useContext } from 'react'
import { ProviderName, useAccountFilter } from './account-filter'
import { Loader2 } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { AccountListFocus } from './account-list-focus'
import { SettingsGroupScrollRows } from '../section-layout/SettingsGroup'
import { SortableAccountRows, type SavedAccountReorder } from './sortable-account-rows'

export function AccountRowActionButton({
  icon,
  label,
  onClick,
  disabled = false,
  pending = false,
  destructive = false,
  className
}: {
  icon: React.ReactNode
  label: string
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
  disabled?: boolean
  pending?: boolean
  destructive?: boolean
  className?: string
}): React.JSX.Element {
  const isDisabled = disabled || pending
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* aria-disabled keeps the button focusable/hoverable for tooltip access while guarding activation. */}
        <Button
          variant={destructive ? 'ghost-muted-destructive' : 'ghost-muted'}
          size="icon-xs"
          onClick={(event) => {
            if (isDisabled) {
              event.preventDefault()
              event.stopPropagation()
              return
            }
            onClick(event)
          }}
          aria-disabled={isDisabled || undefined}
          aria-label={label}
          className={cn('size-[26px] aria-disabled:cursor-default', className)}
        >
          {pending ? <Loader2 className="size-3.5 animate-spin" /> : icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function SavedAccountList<T extends { id: string }>({
  accounts,
  getSearchText,
  renderAccount,
  emptyState,
  resetKey,
  t = translate,
  className,
  reorder
}: {
  accounts: readonly T[]
  getSearchText: (account: T) => string
  renderAccount: (account: T, orderHandle?: React.ReactNode) => React.ReactNode
  emptyState?: React.ReactNode
  resetKey?: string
  t?: Translate
  className?: string
  reorder?: SavedAccountReorder<T>
}): React.JSX.Element | null {
  const { query, match } = useAccountFilter()
  const provider = useContext(ProviderName)
  if (accounts.length === 0) {
    return !query && emptyState ? <>{emptyState}</> : null
  }
  const sortable = reorder && accounts.length > 1 && !query ? reorder : null
  const shown = sortable
    ? accounts
    : accounts.filter((account) => !query || match(getSearchText(account)))
  const accountsLabel = t('auto.components.status.bar.AccountSwitchList.accounts', 'Accounts')
  return (
    <div className={cn('@container', className)} key={resetKey}>
      <SettingsGroupScrollRows
        preserveRowState
        rowCount={shown.length}
        label={provider ? `${provider} · ${accountsLabel}` : accountsLabel}
      >
        <AccountListFocus>
          {sortable ? (
            <SortableAccountRows
              accounts={accounts}
              renderAccount={renderAccount}
              reorder={sortable}
              t={t}
            />
          ) : (
            shown.map((account) => renderAccount(account))
          )}
        </AccountListFocus>
      </SettingsGroupScrollRows>
    </div>
  )
}
