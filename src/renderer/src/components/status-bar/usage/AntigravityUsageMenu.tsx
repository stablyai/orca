import React from 'react'
import { Power } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'

/** Antigravity details submenu with a quiet risk note and a one-click off switch. */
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
      <p className="px-2 py-1 text-[11.5px] leading-snug text-muted-foreground">
        {t(
          'antigravity.usage.submenuNote',
          'Not officially supported. Enabled at your discretion.'
        )}
      </p>
      <DropdownMenuSeparator />
      {onDisable ? (
        <DropdownMenuItem onSelect={onDisable}>
          <Power className="size-3.5 text-muted-foreground" />
          {t('antigravity.usage.turnOff', 'Turn off usage')}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem onSelect={onManageAccounts}>
        {t('auto.components.status.bar.StatusBar.75ded02687', 'Manage Accounts…')}
      </DropdownMenuItem>
    </ProviderDetailsMenu>
  )
}
