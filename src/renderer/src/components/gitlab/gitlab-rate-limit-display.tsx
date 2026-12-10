import React, { useCallback, useEffect, useRef, useState } from 'react'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAutomaticTrackerReadsForHost } from '@/store/github/refresh/use-automatic-tracker-reads'
import { Gauge, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { isWslDistroNotRunningRefusal } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type {
  GetGitLabRateLimitResult,
  GitLabRateLimitSnapshot
} from '../../../../shared/gitlab/gitlab-types'
import { useProviderRateLimitScope } from '@/components/provider-accounts/use-provider-host-scope'
import { ProviderHostScopeControl } from '@/components/provider-accounts/ProviderHostScopeControl'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { formatUiNarrowDurationFromSeconds } from '@/i18n/relative-time-format'

const REFRESH_INTERVAL_MS = 60_000

export function formatGitLabRateLimitReset(
  resetAt: number | null,
  t: Translate = translate,
  intlLocale?: string
): string {
  if (resetAt === null) {
    return t('auto.components.gitlab.gitlab.rate.limit.display.resetUnknown', 'unknown')
  }
  return formatUiNarrowDurationFromSeconds(
    Math.max(0, resetAt - Math.floor(Date.now() / 1000)),
    intlLocale
  )
}

export function toneForGitLabBucket(remaining: number, limit: number): 'ok' | 'warn' | 'crit' {
  if (limit <= 0) {
    return 'ok'
  }
  const pct = remaining / limit
  if (pct < 0.1) {
    return 'crit'
  }
  if (pct < 0.25) {
    return 'warn'
  }
  return 'ok'
}

export function useGitLabRateLimitSnapshot(
  target: RuntimeClientTarget,
  options?: { autoRefresh?: boolean }
): {
  snapshot: GitLabRateLimitSnapshot | null
  hasError: boolean
  isFetching: boolean
  automaticReadsAllowed: boolean
  refresh: (force?: boolean) => Promise<void>
} {
  const [snapshot, setSnapshot] = useState<GitLabRateLimitSnapshot | null>(null)
  const [hasError, setHasError] = useState(false)
  const [isFetching, setIsFetching] = useState(false)
  const latestToken = useRef(0)
  const hasSnapshot = useRef(false)
  const allowed = useAutomaticTrackerReadsForHost(runtimeTargetEnvironmentId(target))
  const autoRefresh = allowed && (options?.autoRefresh ?? true)

  const refresh = useCallback(
    async (force = false): Promise<void> => {
      const token = ++latestToken.current
      // A stopped WSL distro (where the CLI lives) is no failure: keep the last numbers if any.
      const keepsLastSnapshot = (error: unknown): boolean =>
        hasSnapshot.current && isWslDistroNotRunningRefusal(error)
      setIsFetching(true)
      try {
        const params = force ? { force: true } : undefined
        const res =
          target.kind === 'environment'
            ? await callRuntimeRpc<GetGitLabRateLimitResult>(
                target,
                'gitlab.rateLimit',
                params ?? {},
                { timeoutMs: 30_000 }
              )
            : ((await window.api.gl.rateLimit(params)) as GetGitLabRateLimitResult | undefined)
        if (token !== latestToken.current) {
          return
        }
        if (res?.ok) {
          hasSnapshot.current = true
          setSnapshot(res.snapshot)
          setHasError(false)
        } else if (!keepsLastSnapshot(res?.error)) {
          setHasError(true)
        }
      } catch (error) {
        if (token === latestToken.current && !keepsLastSnapshot(error)) {
          setHasError(true)
        }
      } finally {
        if (token === latestToken.current) {
          setIsFetching(false)
        }
      }
    },
    [target]
  )

  useEffect(() => {
    if (!autoRefresh) {
      return
    }
    return installWindowVisibilityInterval({
      run: () => void refresh(false),
      intervalMs: REFRESH_INTERVAL_MS
    })
  }, [autoRefresh, refresh])

  return { snapshot, hasError, isFetching, refresh, automaticReadsAllowed: allowed }
}

function GitLabRateLimitRows({
  snapshot
}: {
  snapshot: GitLabRateLimitSnapshot
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const rest = snapshot.rest
  if (!rest) {
    return (
      <div className="text-xs text-muted-foreground">
        {t(
          'auto.components.gitlab.gitlab.rate.limit.display.953f7c6062',
          'This GitLab host did not return rate-limit headers.'
        )}
      </div>
    )
  }
  const tone = toneForGitLabBucket(rest.remaining, rest.limit)
  return (
    <div className="flex flex-col gap-1 text-xs">
      <div className="flex items-center justify-between gap-3">
        <span className="text-muted-foreground">
          {t('auto.components.gitlab.gitlab.rate.limit.display.0a891e8935', 'REST API')}
        </span>
        <span
          className={cn(
            'tabular-nums text-foreground',
            tone === 'crit' && 'text-red-600 dark:text-red-300',
            tone === 'warn' && 'text-amber-700 dark:text-amber-300'
          )}
        >
          {t(
            'auto.components.gitlab.gitlab.rate.limit.display.remainingOfLimit',
            '{{remaining}} of {{limit}} left, resets in {{reset}}',
            {
              remaining: rest.remaining,
              limit: rest.limit,
              reset: formatGitLabRateLimitReset(rest.resetAt, t, intlLocale)
            }
          )}
        </span>
      </div>
    </div>
  )
}

export function GitLabRateLimitPanel({
  className,
  target
}: {
  className?: string
  /** The host chosen at the top of Settings. */
  target: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const { snapshot, hasError, isFetching, refresh, automaticReadsAllowed } =
    useGitLabRateLimitSnapshot(target)
  const budgetScope = useProviderRateLimitScope(target, 'GitLab')

  return (
    <div className={cn('space-y-3 rounded-md border border-border/60 p-3', className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <Gauge className="size-4" />
            {t('auto.components.gitlab.gitlab.rate.limit.display.14e144f7a7', 'GitLab API Budget')}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.gitlab.gitlab.rate.limit.display.2f9c16d6c3',
              'Orca uses REST through the GitLab CLI.'
            )}
          </p>
          <ProviderHostScopeControl
            labelPrefix={t(
              'auto.components.gitlab.gitlab.rate.limit.display.budget_scope_prefix',
              'Budget scope'
            )}
            scope={budgetScope}
            className="text-xs"
          />
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          onClick={() => void refresh(true)}
          disabled={isFetching}
          aria-label={t(
            'auto.components.gitlab.gitlab.rate.limit.display.a2f68645ac',
            'Refresh GitLab API budget'
          )}
        >
          <RefreshCw className={cn('size-3.5', isFetching && 'animate-spin')} />
        </Button>
      </div>
      {hasError ? (
        <div className="text-xs text-muted-foreground">
          {t(
            'auto.components.gitlab.gitlab.rate.limit.display.a2d3d1fdde',
            'GitLab API budget is unavailable.'
          )}
        </div>
      ) : snapshot ? (
        <GitLabRateLimitRows snapshot={snapshot} />
      ) : (
        <div className="text-xs text-muted-foreground">
          {!automaticReadsAllowed && !isFetching
            ? t(
                'settings.privacyMode.budgetPaused',
                'Automatic reads paused. Refresh to load the API budget.'
              )
            : t(
                'auto.components.gitlab.gitlab.rate.limit.display.ebc0e8ecf1',
                'Loading GitLab API budget...'
              )}
        </div>
      )}
    </div>
  )
}
