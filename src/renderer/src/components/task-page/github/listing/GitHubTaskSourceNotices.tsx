import { LoaderCircle } from 'lucide-react'
import type {
  TaskPageFailedSourceRepo,
  TaskPageRepoSourceState,
  TaskPageUnresolvedSourceRepo
} from '@/components/task-page/task-page-cache-selectors'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

const EMPTY_FAILED_REPOS: readonly TaskPageFailedSourceRepo[] = []

function SourceRetryButton({
  retrying,
  listPending,
  onRetry
}: {
  retrying: boolean
  listPending: boolean
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button variant="outline" size="sm" onClick={onRetry} disabled={listPending || retrying}>
      {retrying ? (
        <span className="flex items-center gap-1">
          <LoaderCircle className="h-3 w-3 animate-spin" />
          {t('auto.components.TaskPage.5b6b2af943', 'Retrying…')}
        </span>
      ) : (
        t('auto.components.TaskPage.0bfbf62f75', 'Retry')
      )}
    </Button>
  )
}

function SourceErrorNotice({
  label,
  message,
  retrying,
  listPending,
  onRetry
}: {
  label: string
  message: string
  retrying: boolean
  listPending: boolean
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  // Why: Retry re-fetches force=true via the shared refresh nonce, invalidating any still-failing in-flight request first.
  return (
    <div
      role="alert"
      // Why: aria-atomic re-announces the whole banner on a new same-repo error SRs would otherwise miss (stable key → text-only diff).
      aria-atomic="true"
      className="flex items-center justify-between gap-3 border-b border-border/50 bg-destructive/10 px-4 py-3 text-sm text-destructive"
    >
      <span className="wrap-anywhere">
        {t('auto.components.TaskPage.0c0de0fc0e', "Couldn't load issues from")}{' '}
        <span className="font-mono">{label}</span> — {message}
      </span>
      <SourceRetryButton retrying={retrying} listPending={listPending} onRetry={onRetry} />
    </div>
  )
}

/** Names each repo whose issues failed to load or whose GitHub source is unknown. */
export function GitHubTaskSourceNotices({
  sourceStates,
  unresolvedRepos,
  failedRepos = EMPTY_FAILED_REPOS,
  listPending,
  retryingSourceKeys,
  onRetry
}: {
  sourceStates: readonly TaskPageRepoSourceState[]
  unresolvedRepos: readonly TaskPageUnresolvedSourceRepo[]
  failedRepos?: readonly TaskPageFailedSourceRepo[]
  listPending: boolean
  retryingSourceKeys: ReadonlySet<string>
  onRetry: (sourceKey: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const failedSourceKeys = new Set(failedRepos.map((r) => r.sourceKey))
  const visibleUnresolvedRepos =
    failedSourceKeys.size > 0
      ? unresolvedRepos.filter((r) => !failedSourceKeys.has(r.sourceKey))
      : unresolvedRepos
  return (
    <>
      {sourceStates
        .filter((s) => s.error)
        .map((s) => {
          const err = s.error!
          return (
            <SourceErrorNotice
              key={`source-err-${s.sourceKey}`}
              label={err.source ? `${err.source.owner}/${err.source.repo}` : s.repoLabel}
              message={err.message}
              retrying={retryingSourceKeys.has(s.sourceKey)}
              listPending={listPending}
              onRetry={() => onRetry(s.sourceKey)}
            />
          )
        })}

      {failedRepos.map((r) => (
        <SourceErrorNotice
          key={`source-failed-${r.sourceKey}`}
          label={r.label}
          message={r.message}
          retrying={retryingSourceKeys.has(r.sourceKey)}
          listPending={listPending}
          onRetry={() => onRetry(r.sourceKey)}
        />
      ))}

      {visibleUnresolvedRepos.map((r) => (
        // Why: null-source repos (#9660) render empty like genuine zero — name the repo and offer Retry so a transient resolve blip is recoverable.
        <div
          key={`source-unresolved-${r.sourceKey}`}
          role="status"
          aria-atomic="true"
          className="flex items-center justify-between gap-3 border-b border-border/50 bg-muted/40 px-4 py-3 text-sm text-muted-foreground"
        >
          <span>
            {t('auto.components.TaskPage.noGithubSourceDetected', 'No GitHub source detected for')}{' '}
            <span className="font-mono">{r.label}</span> —{' '}
            {t(
              'auto.components.TaskPage.noGithubSourceDetectedHint',
              'it may have no GitHub remote, or the source could not be resolved.'
            )}
          </span>
          <SourceRetryButton
            retrying={retryingSourceKeys.has(r.sourceKey)}
            listPending={listPending}
            onRetry={() => onRetry(r.sourceKey)}
          />
        </div>
      ))}
    </>
  )
}
