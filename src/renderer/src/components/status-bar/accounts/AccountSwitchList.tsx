import { UserPlus } from 'lucide-react'
import React from 'react'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { AccountUsageList } from './AccountUsageList'
import { usePressedRowRelease } from './use-pressed-row-release'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'

export function AccountSwitchList({
  heading,
  children
}: {
  heading: string
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const pressedRowRelease = usePressedRowRelease()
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
      <div
        {...pressedRowRelease}
        className="@container/accounts max-h-[min(300px,40vh)] overflow-y-auto scrollbar-sleek"
      >
        {children}
      </div>
    </div>
  )
}

/** Groups accounts that need a sign-in below the usable ones. */
export function AccountSwitchSignedOutHeading(): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenuLabel className="mt-1">
      {t('auto.components.status.bar.StatusBar.signedOutAccounts', 'Signed out')}
    </DropdownMenuLabel>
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
