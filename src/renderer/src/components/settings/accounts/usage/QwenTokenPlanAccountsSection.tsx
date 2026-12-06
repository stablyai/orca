import { useState } from 'react'
import { toast } from 'sonner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { runWithFinally } from '@/lib/run-with-finally'
import { ExternalLink, Loader2, Lock, LockOpen, RefreshCw, ShieldCheck } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '../../../../store/index'
import { QWEN_TOKEN_PLAN_SITES } from '../../../../../../shared/agent-accounts/usage-credentials/qwen-token-plan-sites'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { UnsealedCredentialNotice } from '../../../provider-accounts/UnsealedCredentialNotice'
import { QwenTokenPlanCreditsDetail } from '../../../status-bar/usage/QwenTokenPlanCreditsDetail'
import {
  ACCOUNTS_QWEN_TOKEN_PLAN_SECTION_ID,
  QWEN_TOKEN_PLAN_ROW_SEARCH_KEYWORDS
} from '../accounts-qwen-token-plan-search'
import { useQwenTokenPlanCredentials } from './use-qwen-token-plan-credentials'
import {
  usageCredentialAccessNotice,
  usageCredentialSealedElsewhere,
  usageCredentialUnreadableNotice,
  type UsageCredentialHost
} from './usage-credential-host'

const CONSOLE_URL = QWEN_TOKEN_PLAN_SITES.intl.dashboardUrl

export function QwenTokenPlanAccountsSection({
  host
}: {
  host: UsageCredentialHost
}): React.JSX.Element {
  const t = useTranslate()
  const storeUsage = useAppStore((s) => s.rateLimits.qwenTokenPlan)
  const refreshQwenTokenPlanRateLimits = useAppStore((s) => s.refreshQwenTokenPlanRateLimits)
  const hostLabel = host.label
  // This computer's usage poll cannot describe another host's plan.
  const qwenTokenPlanRateLimits = hostLabel === null ? storeUsage : null
  const { status, access, cookieDraft, setCookieDraft, credentialBusy, saveCookie, clearCookie } =
    useQwenTokenPlanCredentials(qwenTokenPlanRateLimits?.updatedAt, host.owner)
  const [refreshing, setRefreshing] = useState(false)

  const webClient = isWebClientLocation()
  const credentialEditable = !webClient && access === 'ready'
  const accessNotice = usageCredentialAccessNotice(host, access, t)
  const unreadableNotice = usageCredentialUnreadableNotice(host, status?.cookieUnreadable, t)
  const cookieEditable =
    credentialEditable && !usageCredentialSealedElsewhere(host, status?.cookieUnreadable)
  const detailsUnavailable = webClient || status?.detailsUnavailable === true
  const cookieConfigured = status?.cookieConfigured === true

  const handleRefreshUsage = async (): Promise<void> => {
    setRefreshing(true)
    await runWithFinally(
      () => refreshQwenTokenPlanRateLimits(),
      () => setRefreshing(false)
    ).catch((error: unknown) => {
      toast.error(
        t(
          'auto.components.settings.QwenTokenPlanAccountsSection.refreshFailed',
          'QwenCloud usage refresh failed.'
        ),
        { description: error instanceof Error ? error.message : String(error) }
      )
    })
  }

  const creditUsage = qwenTokenPlanRateLimits?.creditUsage ?? null
  const usageError =
    qwenTokenPlanRateLimits?.status === 'error' ? (qwenTokenPlanRateLimits.error ?? null) : null

  return (
    <div id={ACCOUNTS_QWEN_TOKEN_PLAN_SECTION_ID} className="scroll-mt-6">
      <SettingsGroup
        title={
          <span className="flex items-center gap-2">
            <AgentIcon agent="qwen-code" size={16} />
            {t(
              'auto.components.settings.QwenTokenPlanAccountsSection.title',
              'QwenCloud Token Plan'
            )}
          </span>
        }
        description={t(
          'auto.components.settings.QwenTokenPlanAccountsSection.subtitle',
          'Track your QwenCloud Token Plan monthly credits in the status bar and on mobile.'
        )}
        action={
          <a
            href={CONSOLE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('auto.components.settings.QwenTokenPlanAccountsSection.consoleLink', 'Open console')}
            <ExternalLink className="size-3" />
          </a>
        }
      >
        <div className="flex items-start gap-3 py-3">
          <ShieldCheck
            className={cn(
              'mt-0.5 size-4 shrink-0',
              cookieConfigured ? 'text-foreground' : 'text-muted-foreground'
            )}
          />
          <div className="min-w-0 flex-1 space-y-0.5">
            {accessNotice ? (
              <p className="text-xs font-medium">{accessNotice}</p>
            ) : detailsUnavailable ? (
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.QwenTokenPlanAccountsSection.detailsUnavailable',
                  'QwenCloud Cookie details are only readable on the computer running Orca.'
                )}
              </p>
            ) : cookieConfigured ? (
              <>
                <p className="text-xs font-medium">
                  {t(
                    'auto.components.settings.QwenTokenPlanAccountsSection.cookieStored',
                    'Cookie header saved'
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {hostLabel === null
                    ? t(
                        'auto.components.settings.QwenTokenPlanAccountsSection.cookieStoredHelp',
                        'Stored locally and sent only to home.qwencloud.com and cs-data.qwencloud.com for usage refreshes.'
                      )
                    : t(
                        'auto.components.settings.QwenTokenPlanAccountsSection.cookieStoredOnHostHelp',
                        'Stored on {{host}} and sent from there only to home.qwencloud.com and cs-data.qwencloud.com for usage refreshes.',
                        { host: hostLabel }
                      )}
                </p>
              </>
            ) : (
              <>
                <p className="text-xs font-medium">
                  {t(
                    'auto.components.settings.QwenTokenPlanAccountsSection.notConfigured',
                    'No QwenCloud session linked'
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t(
                    'auto.components.settings.QwenTokenPlanAccountsSection.notConfiguredHelp',
                    'QwenCloud has no usage API for keys. Paste the Cookie header of a signed-in console request below.'
                  )}
                </p>
              </>
            )}
            {usageError ? <p className="text-xs text-destructive">{usageError}</p> : null}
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
              {t(
                'auto.components.settings.QwenTokenPlanAccountsSection.refreshUsage',
                'Refresh usage'
              )}
            </Button>
          ) : null}
        </div>

        {webClient ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.QwenTokenPlanAccountsSection.hostOnly',
              'Change the QwenCloud Cookie header in the desktop app on the computer running Orca.'
            )}
          </p>
        ) : null}

        <SearchableSetting
          title={t(
            'auto.components.settings.QwenTokenPlanAccountsSection.cookieTitle',
            'Cookie header'
          )}
          description={t(
            'auto.components.settings.QwenTokenPlanAccountsSection.cookieDescription',
            'Sign in at home.qwencloud.com, open browser developer tools, and copy the Cookie header of any request. Stored encrypted when the OS supports it.'
          )}
          keywords={QWEN_TOKEN_PLAN_ROW_SEARCH_KEYWORDS}
          className="space-y-2 py-3"
        >
          <div className="flex items-center gap-2">
            <Label htmlFor="qwen-token-plan-cookie">
              {t(
                'auto.components.settings.QwenTokenPlanAccountsSection.cookieTitle',
                'Cookie header'
              )}
            </Label>
            {!detailsUnavailable ? (
              <Badge variant={cookieConfigured ? 'secondary' : 'outline'}>
                {cookieConfigured ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
                {cookieConfigured
                  ? t('auto.components.settings.QwenTokenPlanAccountsSection.saved', 'Saved')
                  : t(
                      'auto.components.settings.QwenTokenPlanAccountsSection.notSaved',
                      'Not saved'
                    )}
              </Badge>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.QwenTokenPlanAccountsSection.cookieInstructions',
              'Open the Token Plan page at home.qwencloud.com while signed in, then open your browser developer tools and go to Network. Select a request to cs-data.qwencloud.com or home.qwencloud.com and copy its Cookie request header.'
            )}
          </p>
          <UnsealedCredentialNotice
            protection={status?.cookieProtection ?? null}
            credentialName={t(
              'auto.components.settings.QwenTokenPlanAccountsSection.title',
              'QwenCloud Token Plan'
            )}
          />
          {unreadableNotice ? (
            <p className="text-xs text-muted-foreground">{unreadableNotice}</p>
          ) : null}
          <div className="flex gap-2">
            <Input
              id="qwen-token-plan-cookie"
              type="password"
              disabled={credentialBusy || !cookieEditable}
              value={cookieDraft}
              onChange={(e) => setCookieDraft(e.target.value)}
              placeholder={t(
                'auto.components.settings.QwenTokenPlanAccountsSection.cookiePlaceholder',
                'Paste the Cookie header'
              )}
              spellCheck={false}
              className="flex-1"
            />
            <Button
              size="xs"
              onClick={() => void saveCookie()}
              disabled={credentialBusy || !cookieEditable || !cookieDraft.trim()}
              className="shrink-0"
            >
              {credentialBusy ? <Loader2 className="size-3 animate-spin" /> : null}
              {cookieConfigured
                ? t('auto.components.settings.QwenTokenPlanAccountsSection.replace', 'Replace')
                : t('auto.components.settings.QwenTokenPlanAccountsSection.save', 'Save')}
            </Button>
            {cookieConfigured ? (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => void clearCookie()}
                disabled={credentialBusy || !credentialEditable}
                className="shrink-0"
              >
                {t('auto.components.settings.QwenTokenPlanAccountsSection.forget', 'Forget')}
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.QwenTokenPlanAccountsSection.cookieHelp',
              'Used read-only against the console usage page to show monthly credits. The console cookie expires; paste a fresh one when the meter asks.'
            )}
          </p>
        </SearchableSetting>

        {creditUsage ? (
          <SearchableSetting
            title={t(
              'auto.components.settings.QwenTokenPlanAccountsSection.usageTitle',
              'Plan credits'
            )}
            description={t(
              'auto.components.settings.QwenTokenPlanAccountsSection.usageDescription',
              'Credits used this month for the linked Token Plan.'
            )}
            keywords={QWEN_TOKEN_PLAN_ROW_SEARCH_KEYWORDS}
            className="py-3 text-xs"
          >
            <QwenTokenPlanCreditsDetail credits={creditUsage} />
          </SearchableSetting>
        ) : null}
      </SettingsGroup>
    </div>
  )
}
