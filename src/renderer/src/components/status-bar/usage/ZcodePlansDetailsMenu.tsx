import React, { useCallback, useContext, useEffect, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { AccountSwitchSection } from '../accounts/AccountSwitchList'
import { AccountSwitchRowItem } from '../accounts/AccountSwitchRowItem'
import { useZcodePlanCredentials } from '../../settings/accounts/usage/use-zcode-plan-credentials'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import type {
  ProviderRateLimits,
  ZcodePlanUsage
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ACCOUNTS_SECTION_IDS } from '../../settings/accounts/accounts-search'
import { zcodePlanSiteShortLabel } from '../../settings/accounts/usage/zcode-plan-usage-windows'
import { InlineUsageBars, InlineUsageSkeleton } from './InlineProviderUsage'
import { ProviderDetailsMenu, UsageProviderRefreshContext } from './ProviderDetailsMenu'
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
  const refreshContext = useContext(UsageProviderRefreshContext)
  const isRefreshing = refreshContext ? refreshContext.isProviderRefreshing('zcode') : false

  const owner = ownerUsage.owner
  const target = owner?.target
  const ownerKey = target?.kind === 'environment' ? target.environmentId : 'local'
  const [lastPlans, setLastPlans] = useState<{ ownerKey: string; plans: ZcodePlanUsage[] } | null>(
    null
  )
  const currentPlans = ownerUsage.rateLimits.zcodePlans
  useEffect(() => {
    if (!open || !target || (!currentPlans && zcode.status !== 'fetching')) {
      setLastPlans(null)
    } else if (currentPlans?.length) {
      setLastPlans((previous) =>
        previous?.ownerKey === ownerKey && previous.plans === currentPlans
          ? previous
          : { ownerKey, plans: currentPlans }
      )
    }
  }, [open, target, ownerKey, currentPlans, zcode.status])

  // Selecting a plan clears the roster until the host publishes the refreshed accounts.
  const pendingPlans =
    owner && lastPlans?.ownerKey === ownerKey && zcode.status === 'fetching'
      ? lastPlans.plans
      : undefined
  const plans =
    zcode.usageMetadata?.unverifiableOwner || zcode.usageMetadata?.ownerNotSetUp
      ? undefined
      : (currentPlans ?? pendingPlans)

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
        open={open}
        onOpenChange={setOpen}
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
      {open && (
        <PlanAccounts
          key={ownerKey}
          plans={plans}
          ownerUsage={ownerUsage}
          isRefreshing={isRefreshing || !currentPlans}
          pending={!currentPlans}
          onOpenSettings={openAccountSettings}
        />
      )}
    </ProviderDetailsMenu>
  )
}

function PlanAccounts({
  plans,
  ownerUsage,
  isRefreshing,
  pending,
  onOpenSettings
}: {
  plans: ZcodePlanUsage[]
  ownerUsage: OwnerUsageRateLimits
  isRefreshing: boolean
  pending: boolean
  onOpenSettings: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { owner, remoteUnreachable } = ownerUsage
  const credentials = useZcodePlanCredentials(plans[0].rateLimits?.updatedAt, owner?.target)
  const disabled =
    pending ||
    !owner ||
    remoteUnreachable ||
    isWebClientLocation() ||
    credentials.access !== 'ready' ||
    !credentials.supportsMultiPlan ||
    credentials.credentialBusy
  const targets = plans.map((plan, index) => ({ ...plan, active: index === 0 }))
  return (
    <AccountSwitchSection
      heading={t('auto.components.status.bar.AccountSwitchList.accounts', 'Accounts')}
      targets={targets}
      panelShowsActiveAccount
      onOpenSettings={onOpenSettings}
    >
      {targets.map(({ planId, label, site, active, rateLimits }) => (
        <AccountSwitchRowItem
          key={planId}
          label={
            label || t('auto.components.settings.ZcodePlanAccountsSection.title', 'GLM Coding Plan')
          }
          detail={site ? zcodePlanSiteShortLabel(site, t) : null}
          active={active}
          disabled={disabled || active}
          onSelect={(event) => {
            event.preventDefault()
            void credentials.selectPlan(planId)
          }}
        >
          {rateLimits ? (
            <InlineUsageBars
              limits={rateLimits}
              isFetching={isRefreshing || rateLimits.status === 'fetching'}
            />
          ) : (
            <InlineUsageSkeleton />
          )}
        </AccountSwitchRowItem>
      ))}
    </AccountSwitchSection>
  )
}
