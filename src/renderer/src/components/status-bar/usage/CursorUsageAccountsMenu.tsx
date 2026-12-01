import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { Badge } from '@/components/ui/badge'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import type { CursorAccountPoolState } from '../../../../../shared/cursor-accounts/cursor-account-pool-state'

function whenLabel(ms: number | null, locale: string): string | null {
  if (ms === null) {
    return null
  }
  return new Date(ms).toLocaleDateString(locale, { month: 'short', day: 'numeric' })
}

/** Read-only list of Cursor accounts, in the same order Orca spends them. */
export function CursorUsageAccountsMenu({
  pool,
  triggerContent,
  onManageAccounts
}: {
  pool: CursorAccountPoolState
  triggerContent: React.ReactNode
  onManageAccounts: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{triggerContent}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        collisionPadding={{ top: 8, bottom: 32, left: 8, right: 8 }}
        scrollable
        className="w-[440px] max-w-[calc(100vw-1rem)]"
      >
        <div className="flex flex-col gap-2 px-3 py-2">
          {pool.sharedPool ? (
            <p className="text-[11.5px] leading-snug text-muted-foreground">
              {t(
                'auto.components.settings.CursorAccountsSection.sharedPool',
                'These sign-ins share one pool, so Orca does not rotate them.'
              )}
            </p>
          ) : null}
          {pool.accounts.map((account) => {
            const when = whenLabel(account.usage?.resetsAtMs ?? null, locale)
            const meters = [
              ...(account.usage?.buckets.map(
                (bucket) => `${bucket.name} ${Math.round(bucket.usedPercent)}%`
              ) ?? []),
              ...(account.usage?.monthlyPercent !== null && account.usage
                ? [
                    `${t('auto.components.settings.CursorAccountsSection.planTotal', 'Plan')} ${Math.round(account.usage.monthlyPercent)}%`
                  ]
                : [])
            ]
            return (
              <div key={account.id} className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[13px] font-medium text-foreground">
                    {account.email ??
                      account.displayName ??
                      t('auto.components.settings.CursorAccountsSection.signedIn', 'Signed in')}
                  </span>
                  {account.consuming ? (
                    <Badge variant="secondary">
                      {t('auto.components.settings.CursorAccountsSection.inUse', 'In use')}
                    </Badge>
                  ) : null}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {meters.length > 0 ? meters.join(' · ') : (account.usage?.error ?? '')}
                  {when
                    ? ` · ${t('auto.components.settings.CursorAccountsSection.resets', 'Resets {{when}}', { when })}`
                    : ''}
                </p>
              </div>
            )
          })}
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onManageAccounts}>
          {t('auto.components.status.bar.StatusBar.75ded02687', 'Manage Accounts…')}
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
