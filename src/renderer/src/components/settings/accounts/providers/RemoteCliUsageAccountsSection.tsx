import { useEffect, useRef, useState } from 'react'
import { ExternalLink, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  applyOwnerAccountsSnapshot,
  currentOwnerAccountsStream
} from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { COPILOT_AIC_BUCKET_NAME } from '../../../../../../shared/agent-usage/rate-limits/copilot-usage-buckets'
import {
  clampUsedPercent,
  normalizeUsagePercentageDisplay
} from '../../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatRateLimitUserFacingError } from '../../../../../../shared/agent-usage/status-copy/rate-limit-user-facing-error'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { needsKeychainPermission } from '../../../status-bar/usage/usage-roster-row-state'
import { UsageUpdatedAge } from '../../../status-bar/usage/provider-usage-panel'
import { formatBareUsagePercentage } from '../../../status-bar/usage/usage-percentage-label'
import { useUsageAfterReset } from '../../../status-bar/usage/useResetCountdownClock'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { AccountProvider } from '../account-provider'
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
    const snapshot = await callRuntimeRpc(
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
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const intlLocale = useIntlLocale()
  const { limits, now } = useUsageAfterReset(usage)
  // "Last known usage" must sit beside a number that was really read.
  const keepLastRead = provider !== 'grok' && usage?.status === 'error'
  const drawnUsage = keepLastRead ? usage : limits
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
  const grokWindow =
    provider === 'grok' ? (drawnUsage?.weekly ?? drawnUsage?.monthly ?? null) : null
  const cursorPools = provider === 'cursor' ? (drawnUsage?.buckets ?? []) : []
  const cursorMonthly = provider === 'cursor' ? (drawnUsage?.monthly ?? null) : null
  const copilotBuckets = provider === 'copilot' ? (drawnUsage?.buckets ?? []) : []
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
  const signedIn =
    authConfigured ||
    hasReadings ||
    usage?.status === 'ok' ||
    usage?.usageMetadata?.unsupportedUsage === true
  const awaitingReading =
    (!loaded && !usage) ||
    (!hasReadings && (usage?.status === 'idle' || usage?.status === 'fetching'))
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
  const copilotResetsAt = copilotAic?.resetsAt ?? copilotBuckets[0]?.resetsAt ?? null
  const copilotResetDate =
    copilotResetsAt !== null && (keepLastRead || copilotResetsAt > now)
      ? formatResetDate(copilotResetsAt, intlLocale)
      : null

  return (
    <AccountProvider
      id={meta.sectionId}
      usageOnly
      name={header.title}
      limits={usage}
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
            signedIn && hasReadings ? 'text-foreground' : 'text-muted-foreground'
          )}
        />
        <div className="min-w-0 flex-1 space-y-1">
          {awaitingReading ? (
            <p className="text-xs text-muted-foreground">
              {t('auto.components.settings.GrokAccountsSection.ad47a33f72', 'Loading…')}
            </p>
          ) : usage && needsKeychainPermission(usage) ? (
            <>
              <p className="text-xs font-medium">
                {t(
                  'auto.components.settings.CursorAccountsSection.permissionNeeded',
                  'Click Refresh usage to read your Cursor usage'
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.RemoteCliUsageAccountsSection.permissionNeededHelp',
                  "macOS may ask about Cursor's Keychain entry on {{server}}. Answer there, and choose Always Allow to be asked only once.",
                  { server: hostLabel }
                )}
              </p>
            </>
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

      {provider === 'grok' && grokWindow ? (
        <SearchableSetting
          title={
            usage?.weekly
              ? t('auto.components.settings.GrokAccountsSection.a8f3e2c1b4', 'Weekly credits')
              : t('auto.components.settings.GrokAccountsSection.e6dadc1e2b', 'Monthly usage')
          }
          description={
            usage?.weekly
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
              <Badge variant="secondary">
                <span className="tabular-nums">
                  {formatBareUsagePercentage(grokWindow.usedPercent, display, t)}
                </span>
              </Badge>
              {grokWindow.resetDescription ? (
                <span className="text-muted-foreground">
                  {t('auto.components.settings.GrokAccountsSection.c6d1a8f4e2', 'Resets {{when}}', {
                    when: grokWindow.resetDescription
                  })}
                </span>
              ) : null}
              {usage?.status === 'error' ? (
                <span className="text-muted-foreground">
                  <UsageUpdatedAge updatedAt={usage.updatedAt} />
                </span>
              ) : null}
            </div>
            {statusError && usage?.status === 'error' ? (
              <p className="text-xs text-destructive">{statusError}</p>
            ) : null}
          </div>
        </SearchableSetting>
      ) : null}

      {provider === 'cursor' && (cursorPools.length > 0 || cursorMonthly) ? (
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
            {cursorPools.map((pool) => (
              <div key={pool.name} className="flex items-center gap-2 text-xs">
                <Badge variant="secondary">
                  <span className="tabular-nums">
                    {formatBareUsagePercentage(pool.usedPercent, display, t)}
                  </span>
                </Badge>
                <span className="text-muted-foreground">{pool.name}</span>
              </div>
            ))}
            {cursorMonthly ? (
              <div className="flex items-center gap-2 text-xs">
                <Badge variant="secondary">
                  <span className="tabular-nums">
                    {formatBareUsagePercentage(cursorMonthly.usedPercent, display, t)}
                  </span>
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

      {provider === 'copilot' && copilotBuckets.length > 0 ? (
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
            {copilotAic ? (
              <div className="flex items-center gap-2 text-xs">
                <Badge variant="secondary">
                  <span className="tabular-nums">
                    {formatBareUsagePercentage(
                      clampUsedPercent(copilotAic.usedPercent),
                      display,
                      t
                    )}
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
                    {formatBareUsagePercentage(clampUsedPercent(bucket.usedPercent), display, t)}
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
