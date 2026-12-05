import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { GitHubTaskKind } from '../../../../../../shared/work-items/task-github-search'
import {
  GITHUB_TASK_HEADER_SURFACE_CLASS,
  GITHUB_TASK_STICKY_ID_HEADER_CLASS,
  GITHUB_TASK_STICKY_TITLE_HEADER_CLASS,
  GITHUB_TASK_STICKY_ID_CELL_CLASS,
  GITHUB_TASK_STICKY_TITLE_CELL_CLASS
} from '../../task-page-source-context'

type TableShape = {
  activeGithubTaskKind: GitHubTaskKind
  showPRManagementColumns: boolean
  githubTaskGridClass: string
}

/** Column headings shared by the project list and the All of GitHub list. */
export function TaskPageGitHubTableHeader({
  activeGithubTaskKind,
  showPRManagementColumns,
  githubTaskGridClass
}: TableShape): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      // Why: z-40 must beat the rows' sticky left cells (z-20); this stacking context's z sets the whole header's level.
      className={cn(
        'sticky top-0 z-40 grid h-8 gap-3 border-b border-border/50 rail-page-row-gutter text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground [&>span]:flex [&>span]:items-center',
        GITHUB_TASK_HEADER_SURFACE_CLASS,
        githubTaskGridClass
      )}
    >
      <span className={GITHUB_TASK_STICKY_ID_HEADER_CLASS}>
        {t('auto.components.TaskPage.eb10c32872', 'ID')}
      </span>
      <span className={GITHUB_TASK_STICKY_TITLE_HEADER_CLASS}>
        {t('auto.components.TaskPage.5eccb3c841', 'Title / Context')}
      </span>
      {activeGithubTaskKind === 'issues' ? (
        <span>{t('auto.components.TaskPage.8aba10579d', 'Assignees')}</span>
      ) : null}
      {showPRManagementColumns ? (
        <>
          <span>{t('auto.components.TaskPage.f6fa3c97d0', 'Reviewers')}</span>
          <span>{t('auto.components.TaskPage.a7396b05c6', 'Checks')}</span>
          <span>{t('auto.components.TaskPage.443f7dd928', 'Merge')}</span>
        </>
      ) : (
        <span>{t('auto.components.TaskPage.154b0fa623', 'Status')}</span>
      )}
      <span>{t('auto.components.TaskPage.f362667d55', 'Updated')}</span>
      <span />
    </div>
  )
}

export function TaskPageGitHubTableSkeleton({
  showPRManagementColumns,
  githubTaskGridClass
}: Omit<TableShape, 'activeGithubTaskKind'>): React.JSX.Element {
  return (
    // Fill a typical viewport with shimmer rows to avoid a height jump when results arrive.
    <div className="divide-y divide-border/40">
      {Array.from({
        length: 12
      }).map((_, i) => (
        <div
          key={i}
          className={cn('grid min-h-12 gap-3 rail-page-row-gutter py-2.5', githubTaskGridClass)}
        >
          <div className={GITHUB_TASK_STICKY_ID_CELL_CLASS}>
            <div className="h-6 w-16 animate-pulse rounded-md bg-muted/70" />
          </div>
          <div className={GITHUB_TASK_STICKY_TITLE_CELL_CLASS}>
            <div className="h-3.5 w-3/5 animate-pulse rounded bg-muted/70" />
            <div className="mt-1.5 h-3 w-2/5 animate-pulse rounded bg-muted/60" />
          </div>
          {!showPRManagementColumns ? (
            <div className="flex items-center">
              <div className="h-3 w-24 animate-pulse rounded bg-muted/60" />
            </div>
          ) : null}
          {showPRManagementColumns ? (
            <>
              <div className="flex items-center">
                <div className="h-5 w-20 animate-pulse rounded-full bg-muted/70" />
              </div>
              <div className="flex items-center">
                <div className="h-5 w-20 animate-pulse rounded-full bg-muted/70" />
              </div>
              <div className="flex items-center">
                <div className="h-5 w-20 animate-pulse rounded-full bg-muted/70" />
              </div>
            </>
          ) : (
            <div className="flex items-center">
              <div className="h-5 w-14 animate-pulse rounded-full bg-muted/70" />
            </div>
          )}
          <div className="flex items-center">
            <div className="h-3 w-20 animate-pulse rounded bg-muted/60" />
          </div>
          <div className="flex items-center justify-start lg:justify-end">
            <div className="h-7 w-16 animate-pulse rounded-md bg-muted/70" />
          </div>
        </div>
      ))}
    </div>
  )
}
