import type { BitbucketMergeability } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { useTranslate } from '@/i18n/use-translate'

export function BitbucketMergeabilitySummary({
  summary
}: {
  summary?: BitbucketMergeability
}): React.JSX.Element {
  const t = useTranslate()
  const checks =
    summary?.checks.filter((check) => check.blocking || check.status !== 'PASSED') ?? []
  return (
    <div className="space-y-2 text-xs" aria-live="polite">
      <div className="font-medium text-foreground">
        {summary?.state === 'blocked'
          ? t('bitbucket.mergeability.blocked', 'Bitbucket reports merge blockers')
          : summary?.state === 'clear'
            ? t('bitbucket.mergeability.clear', 'No merge blockers reported by Bitbucket')
            : t('bitbucket.mergeability.unknown', 'Merge readiness unknown')}
      </div>
      {checks.map((check) => (
        <div
          key={`${check.label}:${check.detail ?? ''}`}
          className="space-y-0.5 border-l border-border pl-2"
        >
          <div
            className={
              check.blocking
                ? 'break-words font-medium text-destructive'
                : 'break-words font-medium text-foreground'
            }
          >
            {check.conflicts
              ? t('bitbucket.mergeability.conflicts', 'Merge conflicts')
              : check.label}
          </div>
          <div className="text-muted-foreground">
            {check.blocking
              ? check.conflicts
                ? t('bitbucket.mergeability.conflictBlocker', 'Blocking · conflicts')
                : t(
                    'bitbucket.mergeability.policyBlocker',
                    'Blocking · permissions or repository policy'
                  )
              : check.status === 'FAILED'
                ? t('bitbucket.mergeability.advisory', 'Advisory · failed, does not block merging')
                : t('bitbucket.mergeability.unevaluated', 'Not blocking · not yet evaluated')}
          </div>
          {check.detail && <div className="break-words text-foreground">{check.detail}</div>}
        </div>
      ))}
      {!summary?.complete && (
        <div className="text-muted-foreground">
          {t(
            'bitbucket.mergeability.incomplete',
            'Mergeability checks could not be fully read. Refresh the PR to try again.'
          )}
        </div>
      )}
      {summary?.state === 'clear' && (
        <div className="text-muted-foreground">
          {t(
            'bitbucket.mergeability.caveat',
            'Bitbucket may evaluate additional conditions when merging.'
          )}
        </div>
      )}
    </div>
  )
}
