import React from 'react'
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { GhAuthErrorHelp } from '../auth-errors/GhAuthErrorHelp'
import { projectViewErrorMessage } from '../auth-errors/project-view-error-copy'

import type { GitHubProjectViewError } from '../../../../../shared/github/projects/project-result-types'
import type { VisibleProjectTable } from './project-row-filtering'

export function ProjectViewErrorState({
  error,
  totalCount,
  host,
  onOpenInGitHub
}: {
  error: GitHubProjectViewError
  totalCount?: number
  host?: string
  onOpenInGitHub: () => void
}): React.JSX.Element {
  const t = useTranslate()
  if (error.type === 'auth_required' || error.type === 'scope_missing') {
    return (
      <div className="flex flex-1 flex-col items-start gap-3 p-6 text-sm">
        <GhAuthErrorHelp
          error={error as GitHubProjectViewError & { type: 'auth_required' | 'scope_missing' }}
          host={host}
        />
        <OpenInGitHubButton onClick={onOpenInGitHub} />
      </div>
    )
  }
  const copy =
    error.type === 'not_found'
      ? t('projectViews.error.notFoundState', 'Could not find this project or view.')
      : error.type === 'schema_drift'
        ? t('projectViews.error.schemaDrift', 'Could not read this project view.')
        : projectViewErrorMessage(error, { host, totalCount }, t)
  return (
    <div className="flex flex-1 flex-col items-start gap-3 p-6 text-sm">
      <div className="text-muted-foreground">{copy}</div>
      <OpenInGitHubButton onClick={onOpenInGitHub} />
    </div>
  )
}

function OpenInGitHubButton({ onClick }: { onClick: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button size="sm" variant="outline" onClick={onClick}>
      <ExternalLink className="mr-1 size-3.5" />
      {t('auto.components.github.project.ProjectViewWrapper.23b87ba9f7', 'Open in GitHub')}
    </Button>
  )
}

export function ProjectTableSkeleton(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      aria-busy="true"
      aria-label={t(
        'auto.components.github.project.ProjectViewWrapper.463f1205c0',
        'Loading project view'
      )}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <div className="grid items-center gap-3 border-b border-border/60 bg-background/95 px-3 py-2">
        <div className="grid grid-cols-6 items-center gap-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="h-3 w-20 animate-pulse rounded bg-muted/70" />
          ))}
        </div>
      </div>
      <div className="divide-y divide-border/30">
        {Array.from({ length: 12 }).map((_, index) => (
          <div key={index} className="grid min-h-10 grid-cols-5 items-center gap-3 px-3 py-2">
            <div className="h-4 w-3/5 animate-pulse rounded bg-muted/70" />
            <div className="h-4 w-4/5 animate-pulse rounded bg-muted/70" />
            <div className="h-4 w-2/5 animate-pulse rounded-full bg-muted/60" />
            <div className="h-4 w-3/5 animate-pulse rounded bg-muted/60" />
            <div className="h-4 w-1/2 animate-pulse rounded bg-muted/60" />
          </div>
        ))}
      </div>
    </div>
  )
}

/** Unfiltered empty results may be transient; blaming a nonexistent filter would imply data loss. */
export function ProjectItemsEmptyState({
  table
}: {
  table: VisibleProjectTable
}): React.JSX.Element {
  const t = useTranslate()
  if (table.hiddenRows) {
    const { unmatched, unselected } = table.hiddenRows
    return (
      <div className="flex min-h-[120px] flex-col items-center justify-center gap-1 p-6 text-center text-sm text-muted-foreground">
        {unmatched > 0 ? (
          <span>
            {t(
              'projectViews.empty.unmatchedRepos',
              "{{count}} items are hidden because their repositories aren't added to Orca or couldn't be matched to a GitHub remote.",
              {
                count: unmatched,
                defaultValue_one:
                  "{{count}} item is hidden because its repository isn't added to Orca or couldn't be matched to a GitHub remote."
              }
            )}
          </span>
        ) : null}
        {unselected > 0 ? (
          <span>
            {t(
              'projectViews.empty.unselectedRepos',
              "{{count}} items are hidden because their repositories aren't selected in Orca.",
              {
                count: unselected,
                defaultValue_one:
                  "{{count}} item is hidden because its repository isn't selected in Orca."
              }
            )}
          </span>
        ) : null}
      </div>
    )
  }
  const activeFilter = table.activeFilter ?? table.selectedView.filter
  if (activeFilter.trim().length > 0) {
    return (
      <div className="flex min-h-[120px] items-center justify-center p-6 text-center text-sm text-muted-foreground">
        {t(
          'auto.components.github.project.ProjectViewList.4f57d2e0b1',
          "No items match this view's filter."
        )}
      </div>
    )
  }
  return (
    <div className="flex min-h-[120px] flex-col items-center justify-center gap-1 p-6 text-center text-sm text-muted-foreground">
      <span>
        {t(
          'auto.components.github.project.ProjectViewStates.3b9c1d5e47',
          'This view has no items yet.'
        )}
      </span>
      <span className="text-xs">
        {t(
          'auto.components.github.project.ProjectViewStates.7e4a2f80c6',
          'Recently added items can take a while to appear.'
        )}
      </span>
    </div>
  )
}
