import { presentBitbucketMergeabilityCheck } from './bitbucket-mergeability-copy'
import type { BitbucketMergeability } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { useTranslate } from '@/i18n/use-translate'

export function BitbucketMergeabilitySummary({
  summary
}: {
  summary?: BitbucketMergeability
}): React.JSX.Element {
  const t = useTranslate()
  const occurrences = new Map<string, number>()
  const checks =
    summary?.checks
      .filter((check) => check.blocking || check.status !== 'PASSED')
      .map((check) => {
        const identity = JSON.stringify([check.type, check.label, check.detail])
        const occurrence = occurrences.get(identity) ?? 0
        occurrences.set(identity, occurrence + 1)
        return {
          ...check,
          ...presentBitbucketMergeabilityCheck(check, t),
          key: `${identity}:${occurrence}`
        }
      }) ?? []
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
        <div key={check.key} className="space-y-0.5 border-l border-border pl-2">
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
                : check.type === 'pullrequest_state_check'
                  ? t('bitbucket.mergeability.stateBlocker', 'Blocking · pull request state')
                  : check.type === 'merge_queue_check'
                    ? t('bitbucket.mergeability.queueBlocker', 'Blocking · merge queue')
                    : check.type === 'git_mergeability_check'
                      ? t('bitbucket.mergeability.gitBlocker', 'Blocking · Git merge eligibility')
                      : check.type === 'current_user_permission_check'
                        ? t(
                            'bitbucket.mergeability.permissionBlocker',
                            'Blocking · merge permissions'
                          )
                        : check.type === 'standard_merge_check' || check.type?.startsWith('custom_')
                          ? t('bitbucket.mergeability.ruleBlocker', 'Blocking · repository policy')
                          : t('bitbucket.mergeability.otherBlocker', 'Blocking · Bitbucket check')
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
            'Mergeability checks are incomplete or unavailable. Use Refresh mergeability to try again.'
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
