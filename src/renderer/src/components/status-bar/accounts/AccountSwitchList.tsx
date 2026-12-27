import { UserPlus } from 'lucide-react'
import React, { useContext } from 'react'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { AccountUsageList } from './AccountUsageList'
import { cn } from '@/lib/class-names'
import { UsageListContext, UsageListFableContext } from '../usage/UsageLimitLines'
import {
  normalizeUsagePercentageDisplay,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'

export function AccountSwitchList({
  heading,
  display,
  children
}: {
  heading: string
  display: UsagePercentageDisplay
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="pb-1">
      <DropdownMenuLabel>
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate">{heading}</span>
          <span className="flex shrink-0 items-end gap-1 text-right">
            <span className="min-w-9 whitespace-nowrap">
              {display === 'used'
                ? t('auto.components.status.bar.AccountSwitchList.used', 'Used')
                : t('auto.components.status.bar.AccountSwitchList.left', 'Left')}
            </span>
          </span>
        </span>
      </DropdownMenuLabel>
      <div className="max-h-[min(300px,40vh)] overflow-y-auto scrollbar-sleek">{children}</div>
    </div>
  )
}

/** Groups accounts without usage below the others; in the account list it stays while they scroll. */
export function AccountListHeading({ children }: { children: React.ReactNode }): React.JSX.Element {
  const inUsageList = useContext(UsageListContext) !== null
  const belowColumnNames = useContext(UsageListFableContext)
  return (
    <div
      className={
        inUsageList
          ? cn(
              'sticky top-0 z-[2] bg-popover',
              // Same condition as the column names, which are one 22px line.
              belowColumnNames &&
                'group-has-[[role=menuitem]_[data-usage-limits]]/usage-list:top-[22px]'
            )
          : undefined
      }
    >
      <DropdownMenuLabel className={inUsageList ? 'mt-0.5' : 'mt-1'}>{children}</DropdownMenuLabel>
    </div>
  )
}

/** The accounts plus a settings link; the account popover also shows the live reading and every limit. */
export function AccountSwitchSection({
  readings,
  unlisted,
  rosterKnown,
  onlyActiveAccount,
  onOpenSettings,
  children
}: {
  /** What the account popover's rows show; chat's picker leaves it out and keeps its short list. */
  readings?: React.ComponentProps<typeof AccountUsageList>['readings']
  /** The live reading when no listed account can hold it. */
  unlisted?: React.ReactNode
  /** Until the host lists its accounts, the empty roster's only row would claim "System default". */
  rosterKnown: boolean
  onlyActiveAccount: boolean
  onOpenSettings: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  return (
    <>
      {readings ? (
        <AccountUsageList readings={readings} display={display} listed={rosterKnown}>
          {unlisted}
          {rosterKnown ? children : null}
        </AccountUsageList>
      ) : rosterKnown && !onlyActiveAccount ? (
        <AccountSwitchList
          heading={t('auto.components.status.bar.AccountSwitchList.accounts', 'Accounts')}
          display={display}
        >
          {children}
        </AccountSwitchList>
      ) : null}
      {rosterKnown ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onOpenSettings}>
            {onlyActiveAccount ? <UserPlus className="size-3.5" /> : null}
            {onlyActiveAccount
              ? t('auto.components.status.bar.StatusBar.addAnotherAccount', 'Add another account…')
              : t('auto.components.status.bar.StatusBar.75ded02687', 'Manage Accounts…')}
          </DropdownMenuItem>
        </>
      ) : null}
    </>
  )
}
