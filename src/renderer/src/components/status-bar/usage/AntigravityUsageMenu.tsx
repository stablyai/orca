import React from 'react'
import { AlertTriangle, Power } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'

/** Antigravity details submenu with an in-feature risk reminder and a one-click off switch. */
export function AntigravityUsageMenu({
  antigravity,
  triggerContent,
  onManageAccounts,
  onDisable
}: {
  antigravity: ProviderRateLimits
  triggerContent: React.ReactNode
  onManageAccounts: () => void
  onDisable?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const ariaLabel = t(
    'auto.components.status.bar.UsageRosterPanel.openDetails',
    'Open usage details'
  )

  return (
    <ProviderDetailsMenu
      provider={antigravity}
      asSubmenu
      triggerContent={triggerContent}
      ariaLabel={ariaLabel}
    >
      <div className="px-2 py-1.5">
        <div className="flex items-start gap-2 rounded-lg border border-status-warning-border bg-status-warning-background px-2.5 py-2 text-[11.5px] leading-snug text-foreground">
          <AlertTriangle
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0 text-status-warning-text"
          />
          <span>
            <strong className="font-semibold text-status-warning-text">
              {t('antigravity.usage.ownRiskLead', 'Use at your own risk.')}
            </strong>{' '}
            {t(
              'antigravity.usage.inFeatureDisclaimer',
              'Only the usage meter runs background checks; using Antigravity in Orca is unaffected if you turn this off.'
            )}
          </span>
        </div>
      </div>
      <DropdownMenuSeparator />
      {onDisable ? (
        <DropdownMenuItem onSelect={onDisable}>
          <Power className="size-3.5 text-muted-foreground" />
          {t('antigravity.usage.turnOff', 'Turn off usage meter')}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem onSelect={onManageAccounts}>
        {t('auto.components.status.bar.StatusBar.75ded02687', 'Manage Accounts…')}
      </DropdownMenuItem>
    </ProviderDetailsMenu>
  )
}
