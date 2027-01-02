import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { ZCODE_SEARCH_KEYWORDS } from '../accounts-zcode-plan-search'
import { useRequiredField } from '@/components/ui/field-error'
import { useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { ExternalLink, Loader2, Lock, LockOpen, RefreshCw, ShieldCheck } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { ZCODE_PLAN_SITE_CONSOLE_URLS } from '../../../../../../shared/agent-accounts/usage-credentials/zcode-plan-sites'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useNow } from '../../../../lib/window-activity/use-now'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { useUsageAfterReset } from '../../../status-bar/usage/useResetCountdownClock'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { collectZcodeUsageWindows, ZcodeUsageWindowView } from './zcode-plan-usage-windows'
import { ZcodePlanCredentialStatus } from './ZcodePlanCredentialStatus'
import {
  useZcodePlanKeyUsageOnly,
  ZcodePlanKeyUsageOnlySetting
} from './ZcodePlanKeyUsageOnlySetting'
import { ZcodePlanSiteSetting } from './ZcodePlanSiteSetting'
import { useZcodePlanCredentials } from './use-zcode-plan-credentials'
import { ZcodeCliSetupSection } from '../../agents/launch/ZcodeCliSetupSection'
import { UnsealedCredentialNotice } from '../../../provider-accounts/UnsealedCredentialNotice'
import {
  usageCredentialAccessNotice,
  usageCredentialSealedElsewhere,
  usageCredentialUnreadableNotice,
  zcodePlanKeyDescription,
  type UsageCredentialHost
} from './usage-credential-host'
import type { UsageHostSettingsModel } from './use-usage-host-settings'
import { ACCOUNTS_SECTION_IDS } from '../accounts-search'
import { AccountProvider } from '../account-provider'
import { appStoreActions } from '@/store/actions'

export function ZcodePlanAccountsSection({
  host,
  hostNamed,
  hostAvailable,
  usageSettings,
  localSettings,
  updateLocalSettings
}: {
  host: UsageCredentialHost
  /** False when host.label is the generic remote fallback, which cannot fill a {{host}} slot. */
  hostNamed: boolean
  hostAvailable: boolean
  usageSettings: UsageHostSettingsModel
  localSettings: GlobalSettings
  updateLocalSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
}): React.JSX.Element {
  const t = useTranslate()
  const refreshZcodeRateLimits = appStoreActions.refreshZcodeRateLimits
  const hostLabel = host.label
  // This computer’s usage poll cannot describe another host’s plan.
  const zcodeUsage = useAppStoreKey('rateLimits', (r) => (hostLabel === null ? r.zcode : null))
  const credentials = useZcodePlanCredentials(zcodeUsage?.updatedAt, host.owner)
  const { status, access, apiKeyDraft, credentialBusy } = credentials
  const apiKeyField = useRequiredField(apiKeyDraft)
  const [refreshing, setRefreshing] = useState(false)
  const now = useNow(60_000)

  const webClient = isWebClientLocation()
  const usageOnlySetting = useZcodePlanKeyUsageOnly({
    host,
    hostNamed,
    hostAvailable,
    webClient,
    localSettings,
    updateLocalSettings
  })
  const credentialEditable = !webClient && access === 'ready'
  const accessNotice = usageCredentialAccessNotice(host, access, t, hostNamed)
  const site =
    usageSettings.settings?.zcodePlanSite ?? (!webClient && hostLabel === null ? 'zai' : undefined)
  const siteEditable = credentialEditable && usageSettings.settings !== null
  const unreadableNotice = usageCredentialUnreadableNotice(
    host,
    status?.apiKeyUnreadable,
    t,
    hostNamed
  )
  const keyEditable =
    credentialEditable && !usageCredentialSealedElsewhere(host, status?.apiKeyUnreadable)
  const detailsUnavailable = webClient || status?.detailsUnavailable === true
  const consoleUrl = site ? ZCODE_PLAN_SITE_CONSOLE_URLS[site] : undefined
  const apiKeyConfigured = status?.apiKeyConfigured === true

  const handleSiteChange = (value: string): void => {
    if (!siteEditable || (value !== 'zai' && value !== 'bigmodel') || value === site) {
      return
    }
    // The host refreshes after this setting changes; avoid a duplicate request.
    void usageSettings.update({ zcodePlanSite: value })
  }

  const handleRefreshUsage = async (): Promise<void> => {
    setRefreshing(true)
    try {
      await refreshZcodeRateLimits()
    } finally {
      setRefreshing(false)
    }
  }

  const usage = zcodeUsage ?? null
  const { limits: drawnUsage, now: resetNow } = useUsageAfterReset(usage)
  const usageWindows = collectZcodeUsageWindows(drawnUsage)
  const staleUsageError = usage?.status === 'error' ? (usage.error ?? null) : null

  return (
    <AccountProvider
      id={ACCOUNTS_SECTION_IDS.zcode}
      usageOnly
      name="GLM Coding Plan ZCode"
      limits={usage}
      configured={apiKeyConfigured}
      title={
        <span className="flex items-center gap-2">
          <AgentIcon agent="zcode" size={16} />
          {t('auto.components.settings.ZcodePlanAccountsSection.title', 'GLM Coding Plan')}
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
          {accessNotice ? (
            <p className="text-xs font-medium">{accessNotice}</p>
          ) : detailsUnavailable ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.ZcodePlanAccountsSection.detailsUnavailable',
                'Plan credential details are only readable on the computer running Orca.'
              )}
            </p>
          ) : (
            <ZcodePlanCredentialStatus
              hostLabel={hostLabel}
              hostNamed={hostNamed}
              apiKeyConfigured={apiKeyConfigured}
              cliConfigured={status?.zcodeCliConfigured === true}
              site={site}
              usageOnly={usageOnlySetting.usageOnly}
            />
          )}
          {staleUsageError ? <p className="text-xs text-destructive">{staleUsageError}</p> : null}
        </div>
        {hostLabel === null ? (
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
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.ZcodePlanAccountsSection.hostOnly',
            'Change the plan site, API key, and usage-only mode in the desktop app on the computer running Orca.'
          )}
        </p>
      ) : null}

      <ZcodePlanSiteSetting
        site={site}
        disabled={credentialBusy || !siteEditable}
        onSiteChange={handleSiteChange}
      />

      <SearchableSetting
        title={t('auto.components.settings.ZcodePlanAccountsSection.keyTitle', 'API key')}
        description={zcodePlanKeyDescription(host, t, hostNamed)}
        keywords={ZCODE_SEARCH_KEYWORDS}
        className="space-y-2 py-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Label htmlFor="zcode-plan-api-key">
              {t('auto.components.settings.ZcodePlanAccountsSection.keyTitle', 'API key')}
            </Label>
            {!detailsUnavailable ? (
              <Badge variant={apiKeyConfigured ? 'secondary' : 'outline'}>
                {apiKeyConfigured ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
                {apiKeyConfigured
                  ? t('auto.components.settings.ZcodePlanAccountsSection.saved', 'Saved')
                  : t('auto.components.settings.ZcodePlanAccountsSection.notSaved', 'Not saved')}
              </Badge>
            ) : null}
          </div>
        </div>
        <UnsealedCredentialNotice
          protection={status?.apiKeyProtection ?? null}
          credentialName={t(
            'auto.components.settings.ZcodePlanAccountsSection.title',
            'GLM Coding Plan'
          )}
        />
        {unreadableNotice ? (
          <p className="text-xs text-muted-foreground">{unreadableNotice}</p>
        ) : null}
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (apiKeyField.validate()) {
              void credentials.saveApiKey()
            }
          }}
        >
          <Input
            id="zcode-plan-api-key"
            type="password"
            autoComplete="off"
            disabled={credentialBusy || !keyEditable}
            {...apiKeyField.props}
            value={apiKeyDraft}
            onChange={(e) => credentials.setApiKeyDraft(e.target.value)}
            placeholder={t(
              'auto.components.settings.ZcodePlanAccountsSection.keyPlaceholder',
              'Paste your GLM Coding Plan API key'
            )}
            spellCheck={false}
            className="flex-1"
          />
          <Button
            type="submit"
            size="xs"
            disabled={credentialBusy || !keyEditable}
            className="shrink-0"
          >
            {credentialBusy ? <Loader2 className="size-3 animate-spin" /> : null}
            {apiKeyConfigured
              ? t('auto.components.settings.ZcodePlanAccountsSection.replace', 'Replace')
              : t('auto.components.settings.ZcodePlanAccountsSection.save', 'Save')}
          </Button>
          {apiKeyConfigured ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => void credentials.clearApiKey()}
              disabled={credentialBusy || !credentialEditable}
              className="shrink-0"
            >
              {t('auto.components.settings.ZcodePlanAccountsSection.forgetKey', 'Forget key')}
            </Button>
          ) : null}
        </form>
        {apiKeyField.hint}
        {credentials.statusRegion}
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.ZcodePlanAccountsSection.keyHelp',
            'Use your coding tool’s plan key. Changing sites changes where Orca sends it.'
          )}
        </p>
      </SearchableSetting>

      <ZcodePlanKeyUsageOnlySetting model={usageOnlySetting} />

      {!webClient && hostLabel === null ? <ZcodeCliSetupSection /> : null}

      {usageWindows.length > 0 ? (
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
            {usageWindows.map((row) => (
              // The minute clock can trail the reset, which would leave a countdown beside 0%.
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
