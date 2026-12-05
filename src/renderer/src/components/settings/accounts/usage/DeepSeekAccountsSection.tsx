import { useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { runWithFinally } from '@/lib/run-with-finally'
import { ExternalLink, Loader2, Lock, LockOpen, RefreshCw, ShieldCheck } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '../../../../store/index'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { UnsealedCredentialNotice } from '../../../provider-accounts/UnsealedCredentialNotice'
import { PrepaidBalanceDetails } from '../../../status-bar/usage/PrepaidBalanceDetails'
import { useDeepSeekCredentials } from './use-deepseek-credentials'
import {
  deepseekKeyDescription,
  usageCredentialAccessNotice,
  usageCredentialSealedElsewhere,
  usageCredentialUnreadableNotice,
  type UsageCredentialHost
} from './usage-credential-host'

const DEEPSEEK_API_KEYS_URL = 'https://platform.deepseek.com/api_keys'

const SEARCH_KEYWORDS = ['deepseek', 'dsh', 'api key', 'balance', 'credits', 'usage', 'status bar']

export function DeepSeekAccountsSection({
  host,
  hostNamed,
  deepseekRateLimits
}: {
  host: UsageCredentialHost
  /** False when host.label is the generic remote fallback, which cannot fill a {{host}} slot. */
  hostNamed: boolean
  deepseekRateLimits: ProviderRateLimits | null
}): React.JSX.Element {
  const t = useTranslate()
  const refreshDeepSeekRateLimits = useAppStore((s) => s.refreshDeepSeekRateLimits)
  const hostLabel = host.label
  const { status, access, apiKeyDraft, setApiKeyDraft, credentialBusy, saveApiKey, clearApiKey } =
    useDeepSeekCredentials(deepseekRateLimits?.updatedAt, host.owner)
  const [refreshing, setRefreshing] = useState(false)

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
    setRefreshing(true)
    await runWithFinally(
      () => refreshDeepSeekRateLimits(),
      () => setRefreshing(false)
    )
  }

  const balance = deepseekRateLimits?.prepaidBalance ?? null
  const balanceError =
    deepseekRateLimits?.status === 'error' ? (deepseekRateLimits.error ?? null) : null

  return (
    <div id="accounts-deepseek" className="scroll-mt-6">
      <SettingsGroup
        title={
          <span className="flex items-center gap-2">
            <AgentIcon agent="dsh" size={16} />
            {t('auto.components.settings.DeepSeekAccountsSection.title', 'DeepSeek API')}
          </span>
        }
        description={t(
          'auto.components.settings.DeepSeekAccountsSection.subtitle',
          'Track your DeepSeek API prepaid balance in the status bar and on mobile.'
        )}
        action={
          <a
            href={DEEPSEEK_API_KEYS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('auto.components.settings.DeepSeekAccountsSection.consoleLink', 'Get API key')}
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
            {accessNotice ? (
              <p className="text-xs font-medium">{accessNotice}</p>
            ) : detailsUnavailable ? (
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.DeepSeekAccountsSection.detailsUnavailable',
                  'DeepSeek API key details are only readable on the computer running Orca.'
                )}
              </p>
            ) : apiKeyConfigured ? (
              <>
                <p className="text-xs font-medium">
                  {t('auto.components.settings.DeepSeekAccountsSection.keyStored', 'API key saved')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {hostLabel === null
                    ? t(
                        'auto.components.settings.DeepSeekAccountsSection.keyStoredHelp',
                        'Stored locally and sent only to api.deepseek.com for balance checks. Takes priority over DEEPSEEK_API_KEY.'
                      )
                    : !hostNamed
                      ? t(
                          'auto.components.settings.DeepSeekAccountsSection.keyStoredOnHostHelpNoName',
                          'Stored on the remote server and sent from there only to api.deepseek.com for balance checks. Takes priority over DEEPSEEK_API_KEY.'
                        )
                      : t(
                          'auto.components.settings.DeepSeekAccountsSection.keyStoredOnHostHelp',
                          'Stored on {{host}} and sent from there only to api.deepseek.com for balance checks. Takes priority over DEEPSEEK_API_KEY.',
                          { host: hostLabel }
                        )}
                </p>
              </>
            ) : envKeyConfigured ? (
              <>
                <p className="text-xs font-medium">
                  {t(
                    'auto.components.settings.DeepSeekAccountsSection.usingEnv',
                    'Using DEEPSEEK_API_KEY from environment'
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {hostLabel === null
                    ? t(
                        'auto.components.settings.DeepSeekAccountsSection.usingEnvHelp',
                        'Orca reads DEEPSEEK_API_KEY from this computer’s environment. Save a key below to override it.'
                      )
                    : !hostNamed
                      ? t(
                          'auto.components.settings.DeepSeekAccountsSection.usingEnvOnHostHelpNoName',
                          'Orca reads DEEPSEEK_API_KEY from the remote server’s environment. Save a key below to override it.'
                        )
                      : t(
                          'auto.components.settings.DeepSeekAccountsSection.usingEnvOnHostHelp',
                          'Orca reads DEEPSEEK_API_KEY from {{host}}’s environment. Save a key below to override it.',
                          { host: hostLabel }
                        )}
                </p>
              </>
            ) : (
              <>
                <p className="text-xs font-medium">
                  {t(
                    'auto.components.settings.DeepSeekAccountsSection.notConfigured',
                    'No DeepSeek API key linked'
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {hostLabel === null
                    ? t(
                        'auto.components.settings.DeepSeekAccountsSection.notConfiguredHelp',
                        'Save a DeepSeek API key below, or set DEEPSEEK_API_KEY in your environment.'
                      )
                    : !hostNamed
                      ? t(
                          'auto.components.settings.DeepSeekAccountsSection.notConfiguredOnHostHelpNoName',
                          'Save a DeepSeek API key below, or set DEEPSEEK_API_KEY on the remote server.'
                        )
                      : t(
                          'auto.components.settings.DeepSeekAccountsSection.notConfiguredOnHostHelp',
                          'Save a DeepSeek API key below, or set DEEPSEEK_API_KEY on {{host}}.',
                          { host: hostLabel }
                        )}
                </p>
              </>
            )}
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
                'auto.components.settings.DeepSeekAccountsSection.refreshBalance',
                'Refresh balance'
              )}
            </Button>
          ) : null}
        </div>

        {webClient ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.DeepSeekAccountsSection.hostOnly',
              'Change the DeepSeek API key in the desktop app on the computer running Orca.'
            )}
          </p>
        ) : null}

        <SearchableSetting
          title={t('auto.components.settings.DeepSeekAccountsSection.keyTitle', 'API key')}
          description={deepseekKeyDescription(host, t)}
          keywords={SEARCH_KEYWORDS}
          className="space-y-2 py-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Label htmlFor="deepseek-api-key">
                {t('auto.components.settings.DeepSeekAccountsSection.keyTitle', 'API key')}
              </Label>
              {!detailsUnavailable ? (
                <Badge variant={apiKeyConfigured ? 'secondary' : 'outline'}>
                  {apiKeyConfigured ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
                  {apiKeyConfigured
                    ? t('auto.components.settings.DeepSeekAccountsSection.saved', 'Saved')
                    : t('auto.components.settings.DeepSeekAccountsSection.notSaved', 'Not saved')}
                </Badge>
              ) : null}
            </div>
          </div>
          <UnsealedCredentialNotice
            protection={status?.apiKeyProtection ?? null}
            credentialName={t(
              'auto.components.settings.DeepSeekAccountsSection.title',
              'DeepSeek API'
            )}
          />
          {unreadableNotice ? (
            <p className="text-xs text-muted-foreground">{unreadableNotice}</p>
          ) : null}
          <div className="flex gap-2">
            <Input
              id="deepseek-api-key"
              type="password"
              disabled={credentialBusy || !keyEditable}
              value={apiKeyDraft}
              onChange={(e) => setApiKeyDraft(e.target.value)}
              placeholder={t(
                'auto.components.settings.DeepSeekAccountsSection.keyPlaceholder',
                'Paste your DeepSeek API key (sk-...)'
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
                ? t('auto.components.settings.DeepSeekAccountsSection.replace', 'Replace')
                : t('auto.components.settings.DeepSeekAccountsSection.save', 'Save')}
            </Button>
            {apiKeyConfigured ? (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => void clearApiKey()}
                disabled={credentialBusy || !credentialEditable}
                className="shrink-0"
              >
                {t('auto.components.settings.DeepSeekAccountsSection.forgetKey', 'Forget key')}
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.DeepSeekAccountsSection.keyHelp',
              'Used read-only against GET api.deepseek.com/user/balance to show your remaining USD or CNY balance.'
            )}
          </p>
        </SearchableSetting>

        {balance ? (
          <SearchableSetting
            title={t(
              'auto.components.settings.DeepSeekAccountsSection.balanceTitle',
              'Account balance'
            )}
            description={t(
              'auto.components.settings.DeepSeekAccountsSection.balanceDescription',
              'Live prepaid balance for the linked DeepSeek API account.'
            )}
            keywords={SEARCH_KEYWORDS}
            className="py-3 text-xs"
          >
            <PrepaidBalanceDetails balance={balance} />
          </SearchableSetting>
        ) : null}
      </SettingsGroup>
    </div>
  )
}
