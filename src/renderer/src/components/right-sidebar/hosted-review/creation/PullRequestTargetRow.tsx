import IssueSourceSelector from '@/components/github/IssueSourceSelector'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import {
  pullRequestTargetRepo,
  type HostedReviewCreationEligibility
} from '#shared/source-control/hosted-review/hosted-review-contracts'

const identity = (slug: string): { owner: string; repo: string } => {
  const [owner = '', repo = ''] = slug.split('/')
  return { owner, repo }
}

/** Forks only: names the repository Create PR publishes to, with the project's existing source choice. */
export function PullRequestTargetRow({
  repo,
  fork,
  disabled,
  className = 'pb-2'
}: {
  repo: Repo | null | undefined
  fork: HostedReviewCreationEligibility['fork']
  /** A running creation keeps the target of its click. */
  disabled: boolean
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const target = repo && pullRequestTargetRepo(fork, repo)
  if (!repo || !fork?.origin) {
    return null
  }
  return (
    <div
      className={cn('flex min-w-0 items-center gap-2 text-2xs text-muted-foreground', className)}
    >
      <span className="min-w-0 flex-1 break-words" title={target || undefined}>
        {target
          ? t('sourceControl.pullRequestTarget', 'Opens in {{target}}', { target })
          : t(
              'sourceControl.pullRequestTargetUnknown',
              'Fork check failed. Choose Origin to open in {{origin}}.',
              { origin: fork.origin }
            )}
      </span>
      <IssueSourceSelector
        preference={repo.issueSourcePreference}
        origin={identity(fork.origin)}
        // An empty name keeps Origin selectable while GitHub has not confirmed the parent.
        upstream={identity(fork.parent ?? '')}
        disabled={disabled}
        suppressTooltip
        onChange={(next) =>
          // An explicit upstream without that remote makes Tasks report a fallback.
          void appStoreActions.setIssueSourcePreference(
            repo.id,
            repo.path,
            next === 'origin' ? next : 'auto',
            getRepoExecutionHostId(repo)
          )
        }
      />
    </div>
  )
}
