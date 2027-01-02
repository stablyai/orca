import type React from 'react'
import { Gauge, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { GitLabRateLimitSnapshot } from '#shared/gitlab/gitlab-types'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { ApiBudgetRow, formatApiBudgetReset } from '../api-budget/ApiBudgetRow'
import { useApiBudgetSnapshot, type ReadApiBudget } from '../api-budget/use-api-budget-snapshot'

const readGitLabBudget: ReadApiBudget<GitLabRateLimitSnapshot> = (environmentId, params) =>
  environmentId !== null
    ? callRuntimeRpc({ kind: 'environment', environmentId }, 'gitlab.rateLimit', params ?? {}, {
        timeoutMs: 30_000
      })
    : window.api.gl.rateLimit(params)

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
  return (
    <div className="flex flex-col gap-1 text-xs">
      <ApiBudgetRow
        label={t('auto.components.gitlab.gitlab.rate.limit.display.0a891e8935', 'REST API')}
        remaining={rest.remaining}
        limit={rest.limit}
      >
        {t(
          'auto.components.gitlab.gitlab.rate.limit.display.remainingOfLimit',
          '{{remaining}} of {{limit}} left, resets in {{reset}}',
          {
            remaining: rest.remaining,
            limit: rest.limit,
            reset:
              rest.resetAt === null
                ? t('auto.components.gitlab.gitlab.rate.limit.display.resetUnknown', 'unknown')
                : formatApiBudgetReset(rest.resetAt, intlLocale)
          }
        )}
      </ApiBudgetRow>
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
  const { snapshot, hasError, isFetching, refresh } = useApiBudgetSnapshot(target, readGitLabBudget)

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
          {t(
            'auto.components.gitlab.gitlab.rate.limit.display.ebc0e8ecf1',
            'Loading GitLab API budget...'
          )}
        </div>
      )}
    </div>
  )
}
