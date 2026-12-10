import React, { useCallback, useEffect, useRef, useState } from 'react'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAutomaticTrackerReadsForHost } from '@/store/github/refresh/use-automatic-tracker-reads'
import { Gauge, RefreshCw } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { isWslDistroNotRunningRefusal } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type {
  GetRateLimitResult,
  GitHubRateLimitSnapshot
} from '../../../../shared/github/api/rate-limit-types'
import { useProviderRateLimitScope } from '@/components/provider-accounts/use-provider-host-scope'
import { ProviderHostScopeControl } from '@/components/provider-accounts/ProviderHostScopeControl'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiNarrowDurationFromSeconds } from '@/i18n/relative-time-format'

const REFRESH_INTERVAL_MS = 60_000

type BucketKey = 'core' | 'search' | 'graphql'

type BucketMeta = {
  key: BucketKey
  label: string
  description: string
}

const BUCKETS: BucketMeta[] = [
  {
    key: 'core',
    get label() {
      return translate('auto.components.github.github.rate.limit.display.bb227706a6', 'REST')
    },
    get description() {
      return translate('auto.components.github.github.rate.limit.display.c392c749a6', 'REST API')
    }
  },
  {
    key: 'search',
    get label() {
      return translate('auto.components.github.github.rate.limit.display.c377a4f06a', 'Search')
    },
    get description() {
      return translate('auto.components.github.github.rate.limit.display.1f2f28a4de', 'Search API')
    }
  },
  {
    key: 'graphql',
    get label() {
      return translate('auto.components.github.github.rate.limit.display.1daf0f22a9', 'GraphQL')
    },
    get description() {
      return translate('auto.components.github.github.rate.limit.display.01f7323e58', 'GraphQL API')
    }
  }
]

export function formatGitHubRateLimitReset(resetAt: number, intlLocale?: string): string {
  return formatUiNarrowDurationFromSeconds(
    Math.max(0, resetAt - Math.floor(Date.now() / 1000)),
    intlLocale
  )
}

export function toneForGitHubBucket(remaining: number, limit: number): 'ok' | 'warn' | 'crit' {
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

export function useGitHubRateLimitSnapshot(
  target: RuntimeClientTarget,
  options?: { autoRefresh?: boolean }
): {
  snapshot: GitHubRateLimitSnapshot | null
  hasError: boolean
  isFetching: boolean
  automaticReadsAllowed: boolean
  refresh: (force?: boolean) => Promise<void>
} {
  const [snapshot, setSnapshot] = useState<GitHubRateLimitSnapshot | null>(null)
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
            ? await callRuntimeRpc<GetRateLimitResult>(target, 'github.rateLimit', params ?? {}, {
                timeoutMs: 30_000
              })
            : ((await window.api.gh.rateLimit(params)) as GetRateLimitResult | undefined)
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

function GitHubRateLimitRows({
  snapshot
}: {
  snapshot: GitHubRateLimitSnapshot
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  return (
    <div className="flex flex-col gap-1 text-xs">
      {BUCKETS.map((b) => {
        const v = snapshot[b.key]
        const tone = toneForGitHubBucket(v.remaining, v.limit)
        return (
          <div key={b.key} className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{b.description}</span>
            <span
              className={cn(
                'tabular-nums text-foreground',
                tone === 'crit' && 'text-red-600 dark:text-red-300',
                tone === 'warn' && 'text-amber-700 dark:text-amber-300'
              )}
            >
              {t(
                'auto.components.github.github.rate.limit.display.remainingOfLimitResetsIn',
                '{{remaining}} of {{limit}} left · resets in {{reset}}',
                {
                  remaining: v.remaining,
                  limit: v.limit,
                  reset: formatGitHubRateLimitReset(v.resetAt, intlLocale)
                }
              )}
            </span>
          </div>
        )
      })}
    </div>
  )
}

export function GitHubRateLimitPanel({
  className,
  target
}: {
  className?: string
  /** The host chosen at the top of Settings. */
  target: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const { snapshot, hasError, isFetching, refresh, automaticReadsAllowed } =
    useGitHubRateLimitSnapshot(target)
  const budgetScope = useProviderRateLimitScope(target, 'GitHub')

  return (
    <div className={cn('space-y-3 rounded-md border border-border/60 p-3', className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <Gauge className="size-4" />
            {t('auto.components.github.github.rate.limit.display.58c5f88216', 'GitHub API Budget')}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.github.github.rate.limit.display.d5e5de9070',
              'Orca uses REST, Search, and GraphQL through the GitHub CLI.'
            )}
          </p>
          <ProviderHostScopeControl
            labelPrefix={t(
              'auto.components.github.github.rate.limit.display.budget_scope_prefix',
              'Budget scope'
            )}
            scope={budgetScope}
            className="text-xs"
          />
        </div>
        <button
          type="button"
          onClick={() => void refresh(true)}
          disabled={isFetching}
          className="inline-flex size-7 items-center justify-center rounded-md border border-border bg-secondary text-secondary-foreground transition hover:bg-accent disabled:opacity-50"
          aria-label={t(
            'auto.components.github.github.rate.limit.display.d12d3d6f33',
            'Refresh GitHub API budget'
          )}
        >
          <RefreshCw className={cn('size-3.5', isFetching && 'animate-spin')} />
        </button>
      </div>
      {hasError ? (
        <div className="text-xs text-muted-foreground">
          {t(
            'auto.components.github.github.rate.limit.display.34973d4695',
            'GitHub API budget is unavailable.'
          )}
        </div>
      ) : snapshot ? (
        <GitHubRateLimitRows snapshot={snapshot} />
      ) : (
        <div className="text-xs text-muted-foreground">
          {!automaticReadsAllowed && !isFetching
            ? t(
                'settings.privacyMode.budgetPaused',
                'Automatic reads paused. Refresh to load the API budget.'
              )
            : t(
                'auto.components.github.github.rate.limit.display.5509443543',
                'Loading GitHub API budget…'
              )}
        </div>
      )}
    </div>
  )
}
