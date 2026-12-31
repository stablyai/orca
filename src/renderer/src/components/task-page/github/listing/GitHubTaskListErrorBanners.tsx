import { useTranslate } from '@/i18n/use-translate'

/** At most one of the three shows. */
export function GitHubTaskListErrorBanners({
  tasksError,
  githubUnavailable,
  failedCount,
  selectedCount
}: {
  tasksError: string | null
  githubUnavailable: boolean
  failedCount: number
  selectedCount: number
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {tasksError ? (
        <div className="border-b border-border px-4 py-4 text-sm text-destructive wrap-anywhere">
          {tasksError}
        </div>
      ) : null}

      {!tasksError && githubUnavailable ? (
        // Why: name the GitHub outage explicitly so an empty list isn't misread as an Orca bug; takes priority over the count banner.
        <div
          role="alert"
          className="border-b border-border/50 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {t(
            'auto.components.TaskPage.75a38d7df8',
            'GitHub data is temporarily unavailable. Its API may be down, rate-limited, or unreachable. Please try again shortly.'
          )}
        </div>
      ) : null}

      {!tasksError && !githubUnavailable && failedCount > 0 ? (
        // Why: per-repo partial-failure signal, distinct from a hard IPC reject (tasksError); the two are mutually exclusive.
        <div className="border-b border-border/50 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-200">
          {t(
            'auto.components.TaskPage.projectsFailedToLoad',
            '{{failed}} of {{count}} projects failed to load',
            {
              failed: failedCount,
              count: selectedCount,
              defaultValue_one: '{{failed}} of {{count}} project failed to load'
            }
          )}
        </div>
      ) : null}
    </>
  )
}
