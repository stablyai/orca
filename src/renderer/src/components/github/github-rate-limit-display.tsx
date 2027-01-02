import type React from 'react'
import { Gauge, RefreshCw } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { GitHubRateLimitSnapshot } from '#shared/github/api/rate-limit-types'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { ApiBudgetRow, formatApiBudgetReset } from '../api-budget/ApiBudgetRow'
import { useApiBudgetSnapshot, type ReadApiBudget } from '../api-budget/use-api-budget-snapshot'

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

const readGitHubBudget: ReadApiBudget<GitHubRateLimitSnapshot> = (environmentId, params) =>
  environmentId !== null
    ? callRuntimeRpc({ kind: 'environment', environmentId }, 'github.rateLimit', params ?? {}, {
        timeoutMs: 30_000
      })
    : window.api.gh.rateLimit(params)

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
        return (
          <ApiBudgetRow key={b.key} label={b.description} remaining={v.remaining} limit={v.limit}>
            {t(
              'auto.components.github.github.rate.limit.display.remainingOfLimitResetsIn',
              '{{remaining}} of {{limit}} left · resets in {{reset}}',
              {
                remaining: v.remaining,
                limit: v.limit,
                reset: formatApiBudgetReset(v.resetAt, intlLocale)
              }
            )}
          </ApiBudgetRow>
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
  const { snapshot, hasError, isFetching, refresh } = useApiBudgetSnapshot(target, readGitHubBudget)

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
          {t(
            'auto.components.github.github.rate.limit.display.5509443543',
            'Loading GitHub API budget…'
          )}
        </div>
      )}
    </div>
  )
}
