import { useEffect, useRef, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { runWithFinally } from '@/lib/run-with-finally'
import { ExternalLink, Loader2, Lock, LockOpen, RefreshCw, ShieldCheck } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '../../../../store/index'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeUsagePercentageDisplay } from '../../../../../../shared/agent-usage/display/usage-percentage-display'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { UnsealedCredentialNotice } from '../../../provider-accounts/UnsealedCredentialNotice'
import { OpenRouterIcon } from '../../../status-bar/accounts/provider-icons'
import { PrepaidBalanceDetails } from '../../../status-bar/usage/PrepaidBalanceDetails'
import { ProviderExtraUsageSection } from '../../../status-bar/usage/provider-extra-usage-section'
import {
  ACCOUNTS_OPENROUTER_SECTION_ID,
  OPENROUTER_ROW_SEARCH_KEYWORDS,
  getAccountsOpenRouterBalanceRowSearchEntry
} from '../accounts-openrouter-search'
import { useOpenRouterCredentials } from './use-openrouter-credentials'
import {
  openrouterKeyDescription,
  usageCredentialAccessNotice,
  usageCredentialSealedElsewhere,
  usageCredentialUnreadableNotice,
  type UsageCredentialHost
} from './usage-credential-host'

const OPENROUTER_API_KEYS_URL = 'https://openrouter.ai/settings/keys'

function OpenRouterStatusCopy({
  accessNotice,
  detailsUnavailable,
  apiKeyConfigured,
  envKeyConfigured,
  hostLabel,
  hostNamed
}: {
  accessNotice: string | null
  detailsUnavailable: boolean
  apiKeyConfigured: boolean
  envKeyConfigured: boolean
  hostLabel: string | null
  hostNamed: boolean
}): React.JSX.Element {
  const t = useTranslate()
  if (accessNotice) {
    return <p className="text-xs font-medium">{accessNotice}</p>
  }
  if (detailsUnavailable) {
    return (
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.OpenRouterAccountsSection.detailsUnavailable',
          'OpenRouter API key details are only readable on the computer running Orca.'
        )}
      </p>
    )
  }
  if (apiKeyConfigured) {
    return (
      <>
        <p className="text-xs font-medium">
          {t('auto.components.settings.OpenRouterAccountsSection.keyStored', 'API key saved')}
        </p>
        <p className="text-xs text-muted-foreground">
          {hostLabel === null
            ? t(
                'auto.components.settings.OpenRouterAccountsSection.keyStoredHelp',
                'Stored locally and sent only to openrouter.ai for balance checks. Takes priority over OPENROUTER_API_KEY.'
              )
            : !hostNamed
              ? t(
                  'auto.components.settings.OpenRouterAccountsSection.keyStoredOnHostHelpNoName',
                  'Stored on the remote server and sent from there only to openrouter.ai for balance checks. Takes priority over OPENROUTER_API_KEY.'
                )
              : t(
                  'auto.components.settings.OpenRouterAccountsSection.keyStoredOnHostHelp',
                  'Stored on {{host}} and sent from there only to openrouter.ai for balance checks. Takes priority over OPENROUTER_API_KEY.',
                  { host: hostLabel }
                )}
        </p>
      </>
    )
  }
  if (envKeyConfigured) {
    return (
      <>
        <p className="text-xs font-medium">
          {t(
            'auto.components.settings.OpenRouterAccountsSection.usingEnv',
            'Using OPENROUTER_API_KEY from environment'
          )}
        </p>
        <p className="text-xs text-muted-foreground">
          {hostLabel === null
            ? t(
                'auto.components.settings.OpenRouterAccountsSection.usingEnvHelp',
                'Orca reads OPENROUTER_API_KEY from this computer’s environment. Save a key below to override it.'
              )
            : !hostNamed
              ? t(
                  'auto.components.settings.OpenRouterAccountsSection.usingEnvOnHostHelpNoName',
                  'Orca reads OPENROUTER_API_KEY from the remote server’s environment. Save a key below to override it.'
                )
              : t(
                  'auto.components.settings.OpenRouterAccountsSection.usingEnvOnHostHelp',
                  'Orca reads OPENROUTER_API_KEY from {{host}}’s environment. Save a key below to override it.',
                  { host: hostLabel }
                )}
        </p>
      </>
    )
  }
  return (
    <>
      <p className="text-xs font-medium">
        {t(
          'auto.components.settings.OpenRouterAccountsSection.notConfigured',
          'No OpenRouter API key linked'
        )}
      </p>
      <p className="text-xs text-muted-foreground">
        {hostLabel === null
          ? t(
              'auto.components.settings.OpenRouterAccountsSection.notConfiguredHelp',
              'Save an OpenRouter API key below, or set OPENROUTER_API_KEY in your environment.'
            )
          : !hostNamed
            ? t(
                'auto.components.settings.OpenRouterAccountsSection.notConfiguredOnHostHelpNoName',
                'Save an OpenRouter API key below, or set OPENROUTER_API_KEY on the remote server.'
              )
            : t(
                'auto.components.settings.OpenRouterAccountsSection.notConfiguredOnHostHelp',
                'Save an OpenRouter API key below, or set OPENROUTER_API_KEY on {{host}}.',
                { host: hostLabel }
              )}
      </p>
    </>
  )
}

export function OpenRouterAccountsSection({
  host,
  hostNamed,
  openrouterRateLimits
}: {
  host: UsageCredentialHost
  /** False when host.label is the generic remote fallback, which cannot fill a {{host}} slot. */
  hostNamed: boolean
  openrouterRateLimits: ProviderRateLimits | null
}): React.JSX.Element {
  const t = useTranslate()
  const refreshOpenRouterRateLimits = useAppStore((s) => s.refreshOpenRouterRateLimits)
  const usagePercentageDisplay = normalizeUsagePercentageDisplay(
    useAppStore((s) => s.usagePercentageDisplay)
  )
  const hostLabel = host.label
  const { status, access, apiKeyDraft, setApiKeyDraft, credentialBusy, saveApiKey, clearApiKey } =
    useOpenRouterCredentials(openrouterRateLimits?.updatedAt, host.owner)
  const [refreshing, setRefreshing] = useState(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const webClient = isWebClientLocation()
  const credentialEditable = !webClient && access === 'ready'
  const accessNotice = usageCredentialAccessNotice(host, access, t)
  const unreadableNotice = usageCredentialUnreadableNotice(host, status?.apiKeyUnreadable, t)
  const keyEditable =
    credentialEditable && !usageCredentialSealedElsewhere(host, status?.apiKeyUnreadable)
  const detailsUnavailable = webClient || status?.detailsUnavailable === true
  const apiKeyConfigured = status?.apiKeyConfigured === true
  const envKeyConfigured = status?.envKeyConfigured === true

  const handleRefreshBalance = async (): Promise<void> => {
    if (refreshing) {
      return
    }
    setRefreshing(true)
    await runWithFinally(
      () => refreshOpenRouterRateLimits(),
      () => {
        if (mountedRef.current) {
          setRefreshing(false)
        }
      }
    )
  }

  const balance = openrouterRateLimits?.prepaidBalance ?? null
  const keyBudget = openrouterRateLimits?.extraUsage ?? null
  const balanceError =
    openrouterRateLimits?.status === 'error' ||
    (openrouterRateLimits?.status === 'unavailable' &&
      openrouterRateLimits.usageMetadata?.failureKind === 'missing-scope')
      ? (openrouterRateLimits.error ?? null)
      : null

  return (
    <div id={ACCOUNTS_OPENROUTER_SECTION_ID} className="scroll-mt-6">
      <SettingsGroup
        title={
          <span className="flex items-center gap-2">
            <OpenRouterIcon size={16} />
            {t('auto.components.settings.OpenRouterAccountsSection.title', 'OpenRouter')}
          </span>
        }
        description={t(
          'auto.components.settings.OpenRouterAccountsSection.subtitle',
          'Track your OpenRouter credit balance and key budget in the status bar and on mobile.'
        )}
        action={
          <a
            href={OPENROUTER_API_KEYS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('auto.components.settings.OpenRouterAccountsSection.consoleLink', 'Get API key')}
            <ExternalLink className="size-3" />
          </a>
        }
      >
        <div className="flex items-start gap-3 py-3">
          <ShieldCheck
            className={cn(
              'mt-0.5 size-4 shrink-0',
              apiKeyConfigured || envKeyConfigured ? 'text-foreground' : 'text-muted-foreground'
            )}
          />
          <div className="min-w-0 flex-1 space-y-0.5">
            <OpenRouterStatusCopy
              accessNotice={accessNotice}
              detailsUnavailable={detailsUnavailable}
              apiKeyConfigured={apiKeyConfigured}
              envKeyConfigured={envKeyConfigured}
              hostLabel={hostLabel}
              hostNamed={hostNamed}
            />
            {balanceError ? <p className="text-xs text-destructive">{balanceError}</p> : null}
          </div>
          {hostLabel === null ? (
            <Button
              variant="outline"
              size="xs"
              disabled={refreshing}
              onClick={() => void handleRefreshBalance()}
              className="shrink-0"
            >
              {refreshing ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <RefreshCw className="size-3" />
              )}
              {t(
                'auto.components.settings.OpenRouterAccountsSection.refreshBalance',
                'Refresh balance'
              )}
            </Button>
          ) : null}
        </div>

        {webClient ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.OpenRouterAccountsSection.hostOnly',
              'Change the OpenRouter API key in the desktop app on the computer running Orca.'
            )}
          </p>
        ) : null}

        <SearchableSetting
          title={t('auto.components.settings.OpenRouterAccountsSection.keyTitle', 'API key')}
          description={openrouterKeyDescription(host, t)}
          keywords={OPENROUTER_ROW_SEARCH_KEYWORDS}
          className="space-y-2 py-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Label htmlFor="openrouter-api-key">
                {t('auto.components.settings.OpenRouterAccountsSection.keyTitle', 'API key')}
              </Label>
              {!detailsUnavailable ? (
                <Badge variant={apiKeyConfigured ? 'secondary' : 'outline'}>
                  {apiKeyConfigured ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
                  {apiKeyConfigured
                    ? t('auto.components.settings.OpenRouterAccountsSection.saved', 'Saved')
                    : t('auto.components.settings.OpenRouterAccountsSection.notSaved', 'Not saved')}
                </Badge>
              ) : null}
            </div>
          </div>
          <UnsealedCredentialNotice
            protection={status?.apiKeyProtection ?? null}
            credentialName={t(
              'auto.components.settings.OpenRouterAccountsSection.title',
              'OpenRouter'
            )}
          />
          {unreadableNotice ? (
            <p className="text-xs text-muted-foreground">{unreadableNotice}</p>
          ) : null}
          <div className="flex gap-2">
            <Input
              id="openrouter-api-key"
              type="password"
              disabled={credentialBusy || !keyEditable}
              value={apiKeyDraft}
              onChange={(e) => setApiKeyDraft(e.target.value)}
              placeholder={t(
                'auto.components.settings.OpenRouterAccountsSection.keyPlaceholder',
                'Paste your OpenRouter API key (sk-or-...)'
              )}
              spellCheck={false}
              className="flex-1"
            />
            <Button
              size="xs"
              onClick={() => void saveApiKey()}
              disabled={credentialBusy || !keyEditable || !apiKeyDraft.trim()}
              className="shrink-0"
            >
              {credentialBusy ? <Loader2 className="size-3 animate-spin" /> : null}
              {apiKeyConfigured
                ? t('auto.components.settings.OpenRouterAccountsSection.replace', 'Replace')
                : t('auto.components.settings.OpenRouterAccountsSection.save', 'Save')}
            </Button>
            {apiKeyConfigured ? (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => void clearApiKey()}
                disabled={credentialBusy || !credentialEditable}
                className="shrink-0"
              >
                {t('auto.components.settings.OpenRouterAccountsSection.forgetKey', 'Forget key')}
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.OpenRouterAccountsSection.keyHelp',
              'Used read-only against openrouter.ai/api/v1/credits and /api/v1/key to show your remaining USD credits and optional spend cap.'
            )}
          </p>
        </SearchableSetting>

        {balance || keyBudget ? (
          <SearchableSetting
            {...getAccountsOpenRouterBalanceRowSearchEntry()}
            className="space-y-3 py-3 text-xs"
          >
            {balance ? <PrepaidBalanceDetails balance={balance} /> : null}
            {keyBudget ? (
              <ProviderExtraUsageSection
                balance={keyBudget}
                provider="openrouter"
                textClass="text-foreground"
                mutedClass="text-muted-foreground"
                faintClass="text-muted-foreground/80"
                emptyBarClass="bg-muted"
                usagePercentageDisplay={usagePercentageDisplay}
              />
            ) : null}
          </SearchableSetting>
        ) : null}
      </SettingsGroup>
    </div>
  )
}
