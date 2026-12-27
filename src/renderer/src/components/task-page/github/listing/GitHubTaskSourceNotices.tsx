import { LoaderCircle } from 'lucide-react'
import type {
  TaskPageRepoSourceState,
  TaskPageUnresolvedSourceRepo
} from '@/components/task-page/task-page-cache-selectors'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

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

/** Names each repo whose issues failed to load or whose GitHub source is unknown. */
export function GitHubTaskSourceNotices({
  sourceStates,
  unresolvedRepos,
  listPending,
  retryingSourceKeys,
  onRetry
}: {
  sourceStates: readonly TaskPageRepoSourceState[]
  unresolvedRepos: readonly TaskPageUnresolvedSourceRepo[]
  listPending: boolean
  retryingSourceKeys: ReadonlySet<string>
  onRetry: (sourceKey: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {sourceStates
        .filter((s) => s.error)
        .map((s) => {
          const err = s.error!
          // Why: Retry re-fetches force=true via the shared refresh nonce, invalidating any still-failing in-flight request first.
          return (
            <div
              key={`source-err-${s.repoId}`}
              role="alert"
              // Why: aria-atomic re-announces the whole banner on a new same-repo error SRs would otherwise miss (stable key → text-only diff).
              aria-atomic="true"
              className="flex items-center justify-between gap-3 border-b border-border/50 bg-destructive/10 px-4 py-3 text-sm text-destructive"
            >
              <span className="wrap-anywhere">
                {t('auto.components.TaskPage.0c0de0fc0e', "Couldn't load issues from")}{' '}
                <span className="font-mono">
                  {err.source.owner}/{err.source.repo}
                </span>{' '}
                — {err.message}
              </span>
              <SourceRetryButton
                retrying={retryingSourceKeys.has(s.sourceKey)}
                listPending={listPending}
                onRetry={() => onRetry(s.sourceKey)}
              />
            </div>
          )
        })}

      {unresolvedRepos.map((r) => (
        // Why: null-source repos (#9660) render empty like genuine zero — name the repo and offer Retry so a transient resolve blip is recoverable.
        <div
          key={`source-unresolved-${r.repoId}`}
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
