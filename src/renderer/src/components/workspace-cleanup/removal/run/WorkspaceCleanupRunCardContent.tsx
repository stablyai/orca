import React from 'react'
import { Loader2, Minus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { Progress } from '@/components/ui/progress'
import { useTranslate } from '@/i18n/use-translate'
import { WorkspaceCleanupRunOutcomeIcon } from './workspace-cleanup-run-outcome-icon'
import {
  getWorkspaceCleanupRunCounts,
  getWorkspaceCleanupRunPhase,
  type WorkspaceCleanupRun
} from './workspace-cleanup-run-store'
import {
  getWorkspaceCleanupRunFinishedTitle,
  openWorkspaceCleanupRunView
} from './workspace-cleanup-run-view'

export function WorkspaceCleanupRunCardContent({
  run,
  onDismiss,
  onMinimize
}: {
  run: WorkspaceCleanupRun
  onDismiss: () => void
  onMinimize?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const counts = getWorkspaceCleanupRunCounts(run)
  const running = getWorkspaceCleanupRunPhase(run) === 'running'
  const finishedTitle = getWorkspaceCleanupRunFinishedTitle(t, counts)
  const runningTitle = t('components.workspace.cleanup.runCard.title', 'Deleting workspaces')
  const minimizeLabel = t('components.workspace.cleanup.runCard.minimize', 'Minimize')

  return (
    <Card
      size="notice"
      role="group"
      aria-label={runningTitle}
      className="relative"
      onKeyDown={(event) => {
        if (running && onMinimize && event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault()
          onMinimize()
        }
      }}
    >
      {!running ? (
        <NoticeCloseButton
          label={t('components.workspace.cleanup.runCard.dismiss', 'Dismiss')}
          onClick={onDismiss}
        />
      ) : null}
      {/* Only this line is live, and it changes at start and finish, never per workspace. */}
      <p role="status" className="sr-only">
        {running ? runningTitle : finishedTitle}
      </p>
      <div className="flex flex-col gap-2 p-3">
        <div className="flex items-center gap-2">
          {running ? (
            <Loader2
              className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
              aria-hidden="true"
            />
          ) : (
            <WorkspaceCleanupRunOutcomeIcon
              hasFailures={counts.failed > 0}
              keptOnly={counts.failed === 0 && counts.deleted === 0 && counts.kept > 0}
            />
          )}
          <span className="min-w-0 flex-1 truncate text-sm font-semibold" aria-hidden="true">
            {running ? runningTitle : finishedTitle}
          </span>
          {running ? (
            <>
              <span
                className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground"
                aria-hidden="true"
              >
                {t('components.workspace.cleanup.runCard.progress', '{{done}}/{{total}}', {
                  done: counts.deleted,
                  total: counts.total
                })}
              </span>
              {onMinimize ? (
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  className="size-[22px] shrink-0"
                  aria-label={minimizeLabel}
                  title={minimizeLabel}
                  onClick={onMinimize}
                >
                  <Minus className="size-3.5" aria-hidden="true" />
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
        {running ? (
          <Progress
            aria-hidden="true"
            value={counts.total === 0 ? 0 : (counts.settled / counts.total) * 100}
            className="h-1.5"
          />
        ) : counts.failed > 0 || counts.kept > 0 ? (
          <div className="flex flex-col gap-1 text-xs">
            {counts.failed > 0 ? (
              <p className="text-destructive">
                {t(
                  'components.workspace.cleanup.done.failedLine',
                  "{{count}} couldn't be deleted.",
                  {
                    count: counts.failed,
                    defaultValue_one: "{{count}} couldn't be deleted."
                  }
                )}
              </p>
            ) : null}
            {counts.kept > 0 ? (
              <p className="text-muted-foreground">
                {t(
                  'workspaceCleanup.removal.toast.keptFolders',
                  '{{count}} folders kept for new checkouts',
                  {
                    count: counts.kept,
                    defaultValue_one: '{{count}} folder kept for new checkout'
                  }
                )}
              </p>
            ) : null}
          </div>
        ) : null}
        <div className="flex justify-end">
          <Button variant="outline" size="xs" onClick={openWorkspaceCleanupRunView}>
            {t('components.workspace.cleanup.runCard.show', 'Show')}
          </Button>
        </div>
      </div>
    </Card>
  )
}
