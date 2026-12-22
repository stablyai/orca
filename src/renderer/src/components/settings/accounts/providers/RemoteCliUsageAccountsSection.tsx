import { useEffect, useRef, useState } from 'react'
import { ExternalLink, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  applyOwnerAccountsSnapshot,
  currentOwnerAccountsStream
} from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { COPILOT_AIC_BUCKET_NAME } from '../../../../../../shared/agent-usage/rate-limits/copilot-usage-buckets'
import { hasUsageData } from '../../../../../../shared/agent-usage/display/usage-provider-windows'
import { clampUsedPercent } from '../../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatRateLimitUserFacingError } from '../../../../../../shared/agent-usage/status-copy/rate-limit-user-facing-error'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { AccountProvider } from '../account-provider'
import { useCurrentUsage } from '../../../status-bar/usage/useCurrentUsage'
import { LastResetUsage } from '../usage/account-usage-limits'
import { CopilotCachedUsageNote } from './CopilotCachedUsageNote'
import {
  REMOTE_CLI_PROVIDER_META,
  remoteCliHeaderCopy,
  remoteCliSearchKeywords,
  remoteCliSignedOutCopy,
  type RemoteCliUsageProvider
} from './remote-cli-usage-section-copy'

const REMOTE_REFRESH_TIMEOUT_MS = 30_000

function formatResetDate(resetsAt: number | null, locale: string): string | null {
  if (!resetsAt) {
    return null
  }
  try {
    return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(
      new Date(resetsAt)
    )
  } catch {
    return null
  }
}

export async function refreshRemoteCliUsage(args: {
  provider?: RemoteCliUsageProvider
  environmentId: string
  isActive: () => boolean
  onRefreshed: (rateLimits: RateLimitState | null) => void
  onFinished: () => void
}): Promise<void> {
  const startedOn = currentOwnerAccountsStream(args.environmentId)
  try {
    const snapshot = await callRuntimeRpc<ProviderAccountsSnapshot>(
      { kind: 'environment', environmentId: args.environmentId },
      'accounts.list',
      { refreshUsage: true, refreshProvider: args.provider },
      { timeoutMs: REMOTE_REFRESH_TIMEOUT_MS }
    )
    applyOwnerAccountsSnapshot(args.environmentId, snapshot, startedOn)
    if (args.isActive()) {
      args.onRefreshed(snapshot.rateLimits)
    }
  } catch {
    // Errors keep the server's last published usage; the stream owns reachability.
  } finally {
    if (args.isActive()) {
      args.onFinished()
    }
  }
}

/** Remote-host-only Grok, Cursor, and Copilot usage section; never reads local desktop sign-ins. */
export function RemoteCliUsageAccountsSection({
  provider,
  environmentId,
  hostLabel,
  usage,
  authConfigured,
  loaded,
  onRefreshed
}: {
  provider: RemoteCliUsageProvider
  environmentId: string
  hostLabel: string
  usage: ProviderRateLimits | null
  authConfigured: boolean
  loaded: boolean
  onRefreshed: (rateLimits: RateLimitState | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const currentUsage = useCurrentUsage(usage)
  const current = currentUsage.limits
  const [refreshing, setRefreshing] = useState(false)
  const mountedRef = useRef(true)
  const envRef = useRef(environmentId)

  useEffect(() => {
    envRef.current = environmentId
  }, [environmentId])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const handleRefreshUsage = (): void => {
    const startedEnv = environmentId
    setRefreshing(true)
    void refreshRemoteCliUsage({
      provider,
      environmentId: startedEnv,
      isActive: () => mountedRef.current && envRef.current === startedEnv,
      onRefreshed,
      onFinished: () => setRefreshing(false)
    })
  }

  const meta = REMOTE_CLI_PROVIDER_META[provider]
  const keywords = remoteCliSearchKeywords(provider)
  const header = remoteCliHeaderCopy(provider, hostLabel, t)
  const grokWindow = provider === 'grok' ? (current?.weekly ?? current?.monthly ?? null) : null
  const grokIsWeekly = (grokWindow ?? currentUsage.lastReset?.window) === usage?.weekly
  const cursorPools = provider === 'cursor' ? (current?.buckets ?? []) : []
  const cursorMonthly = provider === 'cursor' ? (current?.monthly ?? null) : null
  const copilotBuckets = provider === 'copilot' ? (current?.buckets ?? []) : []
  const copilotAic =
    copilotBuckets.find((bucket) => bucket.name === COPILOT_AIC_BUCKET_NAME) ?? null
  const copilotSecondary = copilotBuckets.filter(
    (bucket) => bucket.name !== COPILOT_AIC_BUCKET_NAME
  )
  const hasReadings =
    grokWindow !== null ||
    cursorPools.length > 0 ||
    cursorMonthly !== null ||
    copilotBuckets.length > 0
  const lastReset = hasReadings ? null : currentUsage.lastReset
  // A reading proves the sign-in even after its limits reset.
  const hasBeenRead = hasReadings || (usage !== null && hasUsageData(usage))
  const signedIn =
    authConfigured ||
    hasBeenRead ||
    usage?.status === 'ok' ||
    usage?.usageMetadata?.unsupportedUsage === true
  const awaitingReading =
    (!loaded && !usage) ||
    (!hasBeenRead && (usage?.status === 'idle' || usage?.status === 'fetching'))
  // A reasonless unavailable snapshot with updatedAt 0 means polling is disabled on the remote host.
  const disabledOnHost =
    usage !== null &&
    usage.status === 'unavailable' &&
    usage.updatedAt === 0 &&
    usage.error === null
  const usageUnavailable = loaded && !authConfigured && (usage === null || disabledOnHost)
  const statusError =
    usage?.status === 'error' || usage?.status === 'unavailable'
      ? formatRateLimitUserFacingError(usage.error, t) || null
      : null
  const signedOut = remoteCliSignedOutCopy(provider, hostLabel, t)
  const copilotResetDate =
    provider === 'copilot'
      ? formatResetDate(copilotAic?.resetsAt ?? copilotBuckets[0]?.resetsAt ?? null, intlLocale)
      : null

  return (
    <AccountProvider
      id={meta.sectionId}
      usageOnly
      name={header.title}
      limits={usage}
      currentUsage={currentUsage}
      configured={signedIn}
      title={
        <span className="flex items-center gap-2">
          <AgentIcon agent={meta.agent} size={16} />
          {header.title}
        </span>
      }
      description={header.description}
      action={
        <a
          href={meta.docsUrl}
          target="_blank"
          onClick={openAppHttpLinkFromAnchor}
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {header.linkLabel}
          <ExternalLink className="size-3" />
        </a>
      }
    >
      <div className="flex items-start gap-3 py-3">
        <ShieldCheck
          className={cn(
            'mt-0.5 size-4 shrink-0',
            signedIn && hasBeenRead ? 'text-foreground' : 'text-muted-foreground'
          )}
        />
        <div className="min-w-0 flex-1 space-y-1">
          {awaitingReading ? (
            <p className="text-xs text-muted-foreground">
              {t('auto.components.settings.GrokAccountsSection.ad47a33f72', 'Loading…')}
            </p>
          ) : signedIn ? (
            <>
              <p className="truncate text-xs font-medium">
                {t(
                  'auto.components.settings.RemoteCliUsageAccountsSection.signedInOnHost',
                  'Signed in on {{server}}',
                  { server: hostLabel }
                )}
              </p>
              {statusError && !hasReadings ? (
                <p className="text-xs text-muted-foreground">{statusError}</p>
              ) : null}
            </>
          ) : usageUnavailable ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.status.bar.tooltip.unsupportedOwner',
                'Usage unavailable for {{server}}',
                { server: hostLabel }
              )}
            </p>
          ) : (
            <>
              <p className="text-xs font-medium">{signedOut.title}</p>
              <p className="text-xs text-muted-foreground">
                {usage?.status === 'error' ? (statusError ?? signedOut.detail) : signedOut.detail}
              </p>
            </>
          )}
        </div>
        <Button
          variant="outline"
          size="xs"
          disabled={refreshing}
          onClick={handleRefreshUsage}
          className="shrink-0"
        >
          {refreshing ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <RefreshCw className="size-3" />
          )}
          {t('auto.components.settings.GrokAccountsSection.3325d996cb', 'Refresh usage')}
        </Button>
      </div>

      {provider === 'grok' && (grokWindow || lastReset) ? (
        <SearchableSetting
          title={
            grokIsWeekly
              ? t('auto.components.settings.GrokAccountsSection.a8f3e2c1b4', 'Weekly credits')
              : t('auto.components.settings.GrokAccountsSection.e6dadc1e2b', 'Monthly usage')
          }
          description={
            grokIsWeekly
              ? t(
                  'auto.components.settings.GrokAccountsSection.b7e2d9f0a3',
                  'Same weekly credit % as the grok /usage screen in the terminal.'
                )
              : t(
                  'auto.components.settings.GrokAccountsSection.75e396bf42',
                  'Included monthly usage for Grok unified-billing accounts.'
                )
          }
          keywords={keywords}
          className="py-3"
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs">
              {grokWindow ? (
                <Badge variant="secondary">
                  <span className="tabular-nums">{Math.round(grokWindow.usedPercent)}%</span>
                </Badge>
              ) : lastReset ? (
                <LastResetUsage window={lastReset.window} now={currentUsage.now} />
              ) : null}
              {grokWindow?.resetDescription ? (
                <span className="text-muted-foreground">
                  {t('auto.components.settings.GrokAccountsSection.c6d1a8f4e2', 'Resets {{when}}', {
                    when: grokWindow.resetDescription
                  })}
                </span>
              ) : null}
            </div>
            {statusError && usage?.status === 'error' ? (
              <p className="text-xs text-destructive">{statusError}</p>
            ) : null}
          </div>
        </SearchableSetting>
      ) : null}

      {provider === 'cursor' && (cursorPools.length > 0 || cursorMonthly || lastReset) ? (
        <SearchableSetting
          title={t('auto.components.settings.CursorAccountsSection.usageTitle', 'Plan usage')}
          description={t(
            'auto.components.settings.CursorAccountsSection.usageDescription',
            'Cursor bills two pools that reset with your billing cycle, plus on-demand spend once they run out.'
          )}
          keywords={keywords}
          className="py-3"
        >
          <div className="space-y-1">
            {lastReset ? (
              <LastResetUsage
                label={
                  lastReset.window === usage?.monthly
                    ? t('auto.components.settings.CursorAccountsSection.planTotal', 'Plan')
                    : lastReset.label
                }
                window={lastReset.window}
                now={currentUsage.now}
              />
            ) : null}
            {cursorPools.map((pool) => (
              <div key={pool.name} className="flex items-center gap-2 text-xs">
                <Badge variant="secondary">
                  <span className="tabular-nums">{Math.round(pool.usedPercent)}%</span>
                </Badge>
                <span className="text-muted-foreground">{pool.name}</span>
              </div>
            ))}
            {cursorMonthly ? (
              <div className="flex items-center gap-2 text-xs">
                <Badge variant="secondary">
                  <span className="tabular-nums">{Math.round(cursorMonthly.usedPercent)}%</span>
                </Badge>
                <span className="text-muted-foreground">
                  {t('auto.components.settings.CursorAccountsSection.planTotal', 'Plan')}
                </span>
              </div>
            ) : null}
            {(cursorMonthly ?? cursorPools[0])?.resetDescription ? (
              <p className="text-xs text-muted-foreground">
                {t('auto.components.settings.CursorAccountsSection.resets', 'Resets {{when}}', {
                  when: (cursorMonthly ?? cursorPools[0])?.resetDescription ?? ''
                })}
              </p>
            ) : null}
            {statusError && usage?.status === 'error' ? (
              <p className="text-xs text-destructive">{statusError}</p>
            ) : null}
          </div>
        </SearchableSetting>
      ) : null}

      {provider === 'copilot' && (copilotBuckets.length > 0 || lastReset) ? (
        <SearchableSetting
          title={t('auto.components.settings.CopilotAccountsSection.usageTitle', 'AI credits')}
          description={t(
            'auto.components.settings.CopilotAccountsSection.usageDescription',
            'The status bar shows your remaining AI credits. Chat and Completions appear in usage details.'
          )}
          keywords={keywords}
          className="py-3"
        >
          <div className="space-y-1.5">
            {lastReset ? (
              <LastResetUsage
                label={lastReset.label === COPILOT_AIC_BUCKET_NAME ? undefined : lastReset.label}
                window={lastReset.window}
                now={currentUsage.now}
              />
            ) : null}
            {copilotAic ? (
              <div className="flex items-center gap-2 text-xs">
                <Badge variant="secondary">
                  <span className="tabular-nums">
                    {Math.round(100 - clampUsedPercent(copilotAic.usedPercent))}%
                  </span>
                </Badge>
                <span className="text-muted-foreground">
                  {t(
                    'auto.components.settings.CopilotAccountsSection.aicRemaining',
                    'AI credits remaining'
                  )}
                </span>
              </div>
            ) : null}
            {copilotSecondary.map((bucket) => (
              <div key={bucket.name} className="flex items-center gap-2 text-xs">
                <Badge variant="outline">
                  <span className="tabular-nums">
                    {Math.round(100 - clampUsedPercent(bucket.usedPercent))}%
                  </span>
                </Badge>
                <span className="text-muted-foreground">{bucket.name}</span>
              </div>
            ))}
            {copilotResetDate ? (
              <p className="text-xs text-muted-foreground">
                {t('auto.components.settings.CopilotAccountsSection.resets', 'Resets {{when}}', {
                  when: copilotResetDate
                })}
              </p>
            ) : null}
            {usage ? <CopilotCachedUsageNote usage={usage} /> : null}
          </div>
        </SearchableSetting>
      ) : null}
    </AccountProvider>
  )
}
