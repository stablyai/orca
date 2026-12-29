import { ZcodePlanSummaryText } from './ZcodePlanSummaryText'
import { ZCODE_SEARCH_KEYWORDS } from '../accounts-zcode-plan-search'
import { useEffect, useRef, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { ExternalLink, Loader2, Plus, RefreshCw, ShieldCheck } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import {
  ZCODE_PLAN_SITE_CONSOLE_URLS,
  type ZcodePlanSite
} from '#shared/agent-accounts/usage-credentials/zcode-plan-sites'
import type {
  ProviderRateLimits,
  ZcodePlanUsage
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { formatRateLimitUserFacingError } from '#shared/agent-usage/status-copy/rate-limit-user-facing-error'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useUsageAfterReset } from '@/components/status-bar/usage/useResetCountdownClock'
import { useNow } from '@/lib/window-activity/use-now'
import { Button } from '@/components/ui/button'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import {
  collectZcodeUsageWindows,
  resolveZcodeDisplayPlans,
  zcodePlanSiteLabel,
  ZcodeUsageWindowView,
  type ZcodeDisplayPlan
} from './zcode-plan-usage-windows'
import { useZcodePlanCredentials } from './use-zcode-plan-credentials'
import { ZcodePlanCard } from './ZcodePlanCard'
import { ZcodePlanForm } from './ZcodePlanForm'
import { ZcodeCliSetupSection } from '../../agents/launch/ZcodeCliSetupSection'
import { usageCredentialAccessNotice, type UsageCredentialHost } from './usage-credential-host'
import type { UsageHostSettingsModel } from './use-usage-host-settings'
import { ACCOUNTS_SECTION_IDS } from '../accounts-search'
import { AccountProvider, useAccountFilter } from '../account-provider'
import { appStoreActions } from '@/store/actions'

function planSearchText(plan: ZcodeDisplayPlan, siteText: string): string {
  return [plan.label, plan.site ?? '', siteText, plan.usage?.planType ?? ''].join(' ')
}
export function ZcodePlanAccountsSection({
  host,
  hostNamed,
  usageSettings,
  remoteUsage
}: {
  host: UsageCredentialHost
  /** False when host.label is the generic remote fallback, which cannot fill a {{host}} slot. */
  hostNamed: boolean
  usageSettings: UsageHostSettingsModel
  remoteUsage?: {
    usage: ProviderRateLimits | null
    plans?: readonly ZcodePlanUsage[]
    onRefresh?: (isActive: () => boolean) => Promise<void>
  } | null
}): React.JSX.Element {
  const t = useTranslate()
  const refreshZcodeRateLimits = appStoreActions.refreshZcodeRateLimits
  const hostLabel = host.label
  const { query, match } = useAccountFilter('GLM Coding Plan ZCode')
  // This computer's usage poll describes only local plans; remote scopes pass their own snapshot.
  const localZcodeUsage = useAppStoreKey('rateLimits', (r) => (hostLabel === null ? r.zcode : null))
  const localZcodePlans = useAppStoreKey('rateLimits', (r) =>
    hostLabel === null ? r.zcodePlans : undefined
  )
  const zcodeUsage = hostLabel === null ? localZcodeUsage : (remoteUsage?.usage ?? null)
  const zcodePlans = hostLabel === null ? localZcodePlans : remoteUsage?.plans

  const credentials = useZcodePlanCredentials(zcodeUsage?.updatedAt, host.owner)
  const { status, access, supportsMultiPlan, credentialBusy } = credentials
  const [refreshing, setRefreshing] = useState(false)
  const [addingPlan, setAddingPlan] = useState(false)
  const [editingPlanId, setEditingPlanId] = useState<string | null>(null)
  const [selectingPlanId, setSelectingPlanId] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const ownerKeyRef = useRef(host.owner.kind === 'environment' ? host.owner.environmentId : 'local')
  const now = useNow(60_000)

  const currentOwnerKey = host.owner.kind === 'environment' ? host.owner.environmentId : 'local'
  useEffect(() => {
    ownerKeyRef.current = currentOwnerKey
  }, [currentOwnerKey])
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const webClient = isWebClientLocation()
  const credentialEditable = !webClient && access === 'ready'
  const accessNotice = usageCredentialAccessNotice(host, access, t, hostNamed)
  const defaultSite: ZcodePlanSite = usageSettings.settings?.zcodePlanSite ?? 'zai'
  const siteEditable = credentialEditable && usageSettings.settings !== null
  const detailsUnavailable = webClient || status?.detailsUnavailable === true
  const defaultTitle = t(
    'auto.components.settings.ZcodePlanAccountsSection.title',
    'GLM Coding Plan'
  )

  const displayPlans = resolveZcodeDisplayPlans({
    status,
    detailsUnavailable,
    fallbackSite: usageSettings.settings?.zcodePlanSite,
    fallbackLabel: defaultTitle,
    primaryUsage: zcodeUsage ?? null,
    zcodePlans
  })

  const filteredPlans = query
    ? displayPlans.filter((plan) =>
        match(planSearchText(plan, plan.site ? zcodePlanSiteLabel(plan.site, t) : ''))
      )
    : displayPlans

  const apiKeyConfigured = displayPlans.length > 0 || status?.apiKeyConfigured === true
  const separateSiteAndKey = !supportsMultiPlan

  // An older host commits site and key as two writes; the first already repoints key polling.
  const refusesSplitSiteAndKeySave = (values: {
    site: ZcodePlanSite
    apiKey?: string
  }): boolean => {
    if (
      !separateSiteAndKey ||
      !siteEditable ||
      !values.apiKey ||
      values.site === usageSettings.settings?.zcodePlanSite ||
      !apiKeyConfigured
    ) {
      return false
    }
    toast.error(
      t(
        'auto.components.settings.ZcodePlanAccountsSection.splitSiteAndKey',
        'This older Orca host saves the plan site and API key separately. Change one at a time.'
      )
    )
    return true
  }
  const primaryConsoleSite = displayPlans[0]?.site ?? defaultSite
  const consoleUrl = ZCODE_PLAN_SITE_CONSOLE_URLS[primaryConsoleSite]
  const canRefresh = hostLabel === null || Boolean(remoteUsage?.onRefresh)

  const handleRefreshUsage = async (): Promise<void> => {
    const capturedOwnerKey = currentOwnerKey
    setRefreshing(true)
    try {
      if (hostLabel === null) {
        await refreshZcodeRateLimits()
      } else if (remoteUsage?.onRefresh) {
        await remoteUsage.onRefresh(
          () => mountedRef.current && ownerKeyRef.current === capturedOwnerKey
        )
      }
    } finally {
      if (mountedRef.current && ownerKeyRef.current === capturedOwnerKey) {
        setRefreshing(false)
      }
    }
  }

  const handleAddPlan = async (values: {
    label: string
    site: ZcodePlanSite
    apiKey?: string
  }): Promise<boolean> => {
    if (refusesSplitSiteAndKeySave(values)) {
      return false
    }
    if (
      !supportsMultiPlan &&
      siteEditable &&
      values.site !== usageSettings.settings?.zcodePlanSite &&
      !(await usageSettings.update({ zcodePlanSite: values.site }))
    ) {
      return false
    }
    const ok = await credentials.savePlan(values)
    if (ok) {
      setAddingPlan(false)
    }
    return ok
  }

  const handleEditPlan = async (
    plan: ZcodeDisplayPlan,
    values: { label: string; site: ZcodePlanSite; apiKey?: string }
  ): Promise<boolean> => {
    if (refusesSplitSiteAndKeySave(values)) {
      return false
    }
    if (
      !supportsMultiPlan &&
      siteEditable &&
      values.site !== usageSettings.settings?.zcodePlanSite &&
      !(await usageSettings.update({ zcodePlanSite: values.site }))
    ) {
      return false
    }
    const ok = await credentials.savePlan({
      id: plan.id,
      label: values.label || plan.label,
      site: values.site,
      ...(values.apiKey ? { apiKey: values.apiKey } : {})
    })
    if (ok) {
      setEditingPlanId(null)
    }
    return ok
  }

  const handleRemovePlan = async (planId: string): Promise<void> => {
    const ok = await credentials.removePlan(planId)
    if (ok && editingPlanId === planId) {
      setEditingPlanId(null)
    }
  }

  const handleSelectPlan = (planId: string): void => {
    setSelectingPlanId(planId)
    void credentials.selectPlan(planId).finally(() => {
      setSelectingPlanId((current) => (current === planId ? null : current))
    })
  }

  const usage = zcodeUsage ?? null
  const { limits: drawnUsage, now: resetNow } = useUsageAfterReset(usage)
  const cliUsageWindows = displayPlans.length === 0 ? collectZcodeUsageWindows(drawnUsage) : []
  const topLevelError =
    displayPlans.length === 0 && usage?.status === 'error' && usage.error
      ? formatRateLimitUserFacingError(usage.error, t)
      : null
  const nextPlanPlaceholder =
    displayPlans.length === 0
      ? defaultTitle
      : t(
          'auto.components.settings.ZcodePlanAccountsSection.numberedPlanLabel',
          'GLM Coding Plan {{count}}',
          { count: displayPlans.length + 1 }
        )
  const showAddForm = credentialEditable && (displayPlans.length === 0 || addingPlan)

  return (
    <AccountProvider
      id={ACCOUNTS_SECTION_IDS.zcode}
      usageOnly
      name="GLM Coding Plan ZCode"
      count={displayPlans.length > 0 ? displayPlans.length : undefined}
      matchedCount={query && displayPlans.length > 0 ? filteredPlans.length : undefined}
      matches={match() || filteredPlans.length > 0}
      limits={usage}
      configured={apiKeyConfigured}
      title={
        <span className="flex items-center gap-2">
          <AgentIcon agent="zcode" size={16} />
          {defaultTitle}
        </span>
      }
      description={t(
        'auto.components.settings.ZcodePlanAccountsSection.subtitle',
        'Show GLM Coding Plan usage in the status bar with a Z.AI or Zhipu API key. No ZCode CLI required.'
      )}
      action={
        consoleUrl ? (
          <a
            href={consoleUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('auto.components.settings.ZcodePlanAccountsSection.consoleLink', 'Get API key')}
            <ExternalLink className="size-3" />
          </a>
        ) : null
      }
    >
      <div className="flex items-start gap-3 py-3">
        <ShieldCheck
          className={cn(
            'mt-0.5 size-4 shrink-0',
            apiKeyConfigured ? 'text-foreground' : 'text-muted-foreground'
          )}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <ZcodePlanSummaryText
            accessNotice={accessNotice}
            detailsUnavailable={detailsUnavailable}
            displayPlans={displayPlans}
            hostLabel={hostLabel}
            hostNamed={hostNamed}
            cliConfigured={status?.zcodeCliConfigured}
          />
          {topLevelError ? <p className="text-xs text-destructive">{topLevelError}</p> : null}
        </div>
        {canRefresh ? (
          <Button
            variant="outline"
            size="xs"
            disabled={refreshing}
            onClick={() => void handleRefreshUsage()}
            className="shrink-0"
          >
            {refreshing ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <RefreshCw className="size-3" />
            )}
            {t('auto.components.settings.ZcodePlanAccountsSection.refreshUsage', 'Refresh usage')}
          </Button>
        ) : null}
      </div>

      {webClient ? (
        <p className="py-1 text-xs text-muted-foreground">
          {t(
            'auto.components.settings.ZcodePlanAccountsSection.hostOnly',
            'Change the plan site and API key in the desktop app on the computer running Orca.'
          )}
        </p>
      ) : null}

      {filteredPlans.length > 0 || credentialEditable ? (
        <SearchableSetting
          title={t('auto.components.settings.ZcodePlanAccountsSection.plansTitle', 'Coding Plans')}
          description={t(
            'auto.components.settings.ZcodePlanAccountsSection.plansDescription',
            'Link one or more Z.AI or Zhipu BigModel plans to monitor each account’s quota windows. The first plan drives the compact status bar meter.'
          )}
          keywords={ZCODE_SEARCH_KEYWORDS}
          className="space-y-3 py-3"
        >
          {filteredPlans.length > 0 ? (
            <div className="divide-y divide-border/70">
              {filteredPlans.map((plan) => (
                <ZcodePlanCard
                  key={plan.id}
                  plan={plan}
                  isPrimary={displayPlans[0]?.id === plan.id}
                  editing={editingPlanId === plan.id}
                  busy={credentialBusy}
                  selecting={selectingPlanId === plan.id}
                  credentialEditable={credentialEditable}
                  supportsMultiPlan={supportsMultiPlan}
                  siteEditable={siteEditable}
                  detailsUnavailable={detailsUnavailable}
                  host={host}
                  hostNamed={hostNamed}
                  onStartEdit={() => {
                    credentials.clearStatusMessage()
                    setAddingPlan(false)
                    setEditingPlanId(plan.id)
                  }}
                  onCancelEdit={() => setEditingPlanId(null)}
                  onSaveEdit={(values) => handleEditPlan(plan, values)}
                  onRemove={() => void handleRemovePlan(plan.id)}
                  onSelect={() => void handleSelectPlan(plan.id)}
                  onDraftChange={() => credentials.clearStatusMessage()}
                />
              ))}
            </div>
          ) : null}

          {showAddForm ? (
            <ZcodePlanForm
              mode="add"
              idPrefix="zcode-plan-add"
              initialLabel=""
              initialSite={defaultSite}
              defaultLabelPlaceholder={nextPlanPlaceholder}
              busy={credentialBusy}
              disabled={!credentialEditable}
              labelDisabled={!supportsMultiPlan}
              siteDisabled={!supportsMultiPlan && !siteEditable}
              separateSiteAndKey={!supportsMultiPlan}
              host={host}
              hostNamed={hostNamed}
              onSubmit={handleAddPlan}
              onCancel={displayPlans.length > 0 ? () => setAddingPlan(false) : undefined}
              onDraftChange={() => credentials.clearStatusMessage()}
            />
          ) : credentialEditable && supportsMultiPlan ? (
            <div>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={credentialBusy}
                onClick={() => {
                  credentials.clearStatusMessage()
                  setEditingPlanId(null)
                  setAddingPlan(true)
                }}
              >
                <Plus className="size-3.5" />
                {t('auto.components.settings.ZcodePlanAccountsSection.addPlan', 'Add plan')}
              </Button>
            </div>
          ) : credentialEditable && !supportsMultiPlan && displayPlans.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.ZcodePlanAccountsSection.multiPlanOutdatedHost',
                'Update Orca on the remote server to add multiple GLM Coding Plans.'
              )}
            </p>
          ) : null}

          {credentials.statusRegion}
        </SearchableSetting>
      ) : null}

      {!webClient && hostLabel === null ? <ZcodeCliSetupSection /> : null}

      {cliUsageWindows.length > 0 ? (
        <SearchableSetting
          title={t('auto.components.settings.ZcodePlanAccountsSection.usageTitle', 'Plan usage')}
          description={t(
            'auto.components.settings.ZcodePlanAccountsSection.usageDescription',
            'Live quota windows for the linked Coding Plan, refreshed with the status bar usage cycle.'
          )}
          keywords={ZCODE_SEARCH_KEYWORDS}
          className="py-3"
        >
          <div className="space-y-1">
            {cliUsageWindows.map((row) => (
              <ZcodeUsageWindowView key={row.kind} row={row} now={Math.max(now, resetNow)} />
            ))}
            {usage?.planType ? (
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.ZcodePlanAccountsSection.planLevel',
                  'Plan: {{value0}}',
                  { value0: usage.planType }
                )}
              </p>
            ) : null}
          </div>
        </SearchableSetting>
      ) : null}
    </AccountProvider>
  )
}
