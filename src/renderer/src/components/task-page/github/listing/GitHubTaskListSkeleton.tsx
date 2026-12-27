import { cn } from '@/lib/class-names'
import {
  GITHUB_TASK_STICKY_ID_CELL_CLASS,
  GITHUB_TASK_STICKY_TITLE_CELL_CLASS
} from '../../task-page-source-context'

/** Enough shimmer rows to fill a typical viewport, so results arriving cause no height jump. */
export function GitHubTaskListSkeleton({
  gridClass,
  showPRManagementColumns
}: {
  gridClass: string
  showPRManagementColumns: boolean
}): React.JSX.Element {
  return (
    // Fill a typical viewport with shimmer rows to avoid a height jump when results arrive.
    <div className="divide-y divide-border/40">
      {Array.from({
        length: 12
      }).map((_, i) => (
        <div key={i} className={cn('grid min-h-12 gap-3 rail-page-row-gutter py-2.5', gridClass)}>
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
