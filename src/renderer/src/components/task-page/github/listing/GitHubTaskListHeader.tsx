import type { GitHubTaskKind } from '@/components/task-page/task-page-localized-options'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  GITHUB_TASK_HEADER_SURFACE_CLASS,
  GITHUB_TASK_STICKY_ID_HEADER_CLASS,
  GITHUB_TASK_STICKY_TITLE_HEADER_CLASS
} from '../../task-page-source-context'

export function GitHubTaskListHeader({
  taskKind,
  gridClass,
  showPRManagementColumns
}: {
  taskKind: GitHubTaskKind
  gridClass: string
  showPRManagementColumns: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      // Why: z-40 must beat the rows' sticky left cells (z-20); this stacking context's z sets the whole header's level.
      className={cn(
        'sticky top-0 z-40 grid h-8 gap-3 border-b border-border/50 rail-page-row-gutter text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground [&>span]:flex [&>span]:items-center',
        GITHUB_TASK_HEADER_SURFACE_CLASS,
        gridClass
      )}
    >
      <span className={GITHUB_TASK_STICKY_ID_HEADER_CLASS}>
        {t('auto.components.TaskPage.eb10c32872', 'ID')}
      </span>
      <span className={GITHUB_TASK_STICKY_TITLE_HEADER_CLASS}>
        {t('auto.components.TaskPage.5eccb3c841', 'Title / Context')}
      </span>
      {taskKind === 'issues' ? (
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
