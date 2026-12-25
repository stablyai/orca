import React, { useCallback, useContext, useState } from 'react'
import { UserPlus } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type {
  ProviderRateLimits,
  ZcodePlanUsage
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ACCOUNTS_SECTION_IDS } from '../../settings/accounts/accounts-search'
import { zcodePlanSiteShortLabel } from '../../settings/accounts/usage/zcode-plan-usage-windows'
import { InlineUsageSkeleton } from './InlineProviderUsage'
import { ProviderDetailsMenu, UsageProviderRefreshContext } from './ProviderDetailsMenu'
import { ProviderPanel } from './provider-usage-panel'
import type { OwnerUsageRateLimits } from './use-owner-usage-rate-limits'

function formatPlanCardTitle(
  plan: ZcodePlanUsage,
  fallback: string,
  siteText: string | null
): string {
  const name = plan.label || fallback
  return siteText ? `${name} · ${siteText}` : name
}

export function ZcodePlansDetailsMenu({
  zcode,
  ownerUsage,
  asSubmenu = false,
  triggerContent
}: {
  zcode: ProviderRateLimits
  ownerUsage: OwnerUsageRateLimits
  asSubmenu?: boolean
  triggerContent?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const openSettingsPage = appStoreActions.openSettingsPage
  const usagePercentageDisplay = normalizeUsagePercentageDisplay(
    useAppStoreKey('usagePercentageDisplay')
  )
  const refreshContext = useContext(UsageProviderRefreshContext)
  const isRefreshing = refreshContext ? refreshContext.isProviderRefreshing('zcode') : false

  const owner = ownerUsage.owner
  const plans =
    zcode.usageMetadata?.unverifiableOwner || zcode.usageMetadata?.ownerNotSetUp
      ? undefined
      : ownerUsage.rateLimits.zcodePlans

  const openAccountSettings = useCallback((): void => {
    setOpen(false)
    openSettingsTarget({
      pane: 'accounts',
      repoId: null,
      sectionId: ACCOUNTS_SECTION_IDS.zcode,
      ...(owner ? { hostScope: owner.target } : {})
    })
    openSettingsPage()
  }, [openSettingsPage, openSettingsTarget, owner])

  const defaultAria = t(
    'auto.components.status.bar.UsageRosterPanel.openDetails',
    'Open usage details'
  )

  if (!plans || plans.length === 0) {
    return (
      <ProviderDetailsMenu
        provider={zcode}
        asSubmenu={asSubmenu}
        triggerContent={triggerContent}
        ariaLabel={defaultAria}
      />
    )
  }

  const defaultLabel = t(
    'auto.components.settings.ZcodePlanAccountsSection.title',
    'GLM Coding Plan'
  )
  const primary = plans[0]
  const primarySite = primary.site ? zcodePlanSiteShortLabel(primary.site, t) : null
  const primaryLabel = formatPlanCardTitle(primary, defaultLabel, primarySite)
  const secondaryPlans = plans.slice(1)

  return (
    <ProviderDetailsMenu
      provider={primary.rateLimits ?? zcode}
      asSubmenu={asSubmenu}
      triggerContent={triggerContent}
      ariaLabel={defaultAria}
      variant="account"
      accountLabel={primaryLabel}
      open={open}
      onOpenChange={setOpen}
    >
      {secondaryPlans.length > 0 ? (
        <div className="max-h-[min(300px,45vh)] space-y-2 overflow-y-auto px-2 pb-2 scrollbar-sleek">
          {secondaryPlans.map((plan) => {
            const siteText = plan.site ? zcodePlanSiteShortLabel(plan.site, t) : null
            const cardTitle = formatPlanCardTitle(plan, defaultLabel, siteText)
            return (
              <Card key={plan.planId} size="sm">
                <div className="space-y-3 px-2.5">
                  <div className="min-h-5 min-w-0 truncate text-sm font-medium" title={cardTitle}>
                    {cardTitle}
                  </div>
                  {plan.rateLimits ? (
                    <ProviderPanel
                      p={plan.rateLimits}
                      embedded
                      showResetCredits={false}
                      usagePercentageDisplay={usagePercentageDisplay}
                      className={
                        isRefreshing ? 'animate-pulse motion-reduce:animate-none' : undefined
                      }
                    />
                  ) : (
                    <InlineUsageSkeleton />
                  )}
                </div>
              </Card>
            )
          })}
        </div>
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={openAccountSettings}>
        {secondaryPlans.length === 0 ? (
          <>
            <UserPlus className="size-3.5" />
            {t('auto.components.status.bar.StatusBar.addAnotherAccount', 'Add another account…')}
          </>
        ) : (
          t('auto.components.status.bar.StatusBar.75ded02687', 'Manage Accounts…')
        )}
      </DropdownMenuItem>
    </ProviderDetailsMenu>
  )
}
