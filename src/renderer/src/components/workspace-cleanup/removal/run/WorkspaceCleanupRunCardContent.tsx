import React, { useEffect } from 'react'
import { Loader2, Minus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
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
  onMinimize: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const counts = getWorkspaceCleanupRunCounts(run)
  const running = getWorkspaceCleanupRunPhase(run) === 'running'
  const finishedTitle = getWorkspaceCleanupRunFinishedTitle(t, counts)
  const runningTitle = t('components.workspace.cleanup.runCard.title', 'Deleting workspaces')
  const minimizeLabel = t('components.workspace.cleanup.runCard.minimize', 'Minimize')

  useEffect(() => {
    if (!running) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      // Menus, dialogs and the chat composer consume Escape with preventDefault before it bubbles here.
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        onMinimize()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [running, onMinimize])

  return (
    <Card size="notice" role="group" aria-label={runningTitle}>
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
            <WorkspaceCleanupRunOutcomeIcon hasFailures={counts.failed > 0} />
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
            </>
          ) : (
            <Button
              variant="ghost-muted"
              size="icon-xs"
              className="size-[22px] shrink-0"
              aria-label={t('components.workspace.cleanup.runCard.dismiss', 'Dismiss')}
              onClick={onDismiss}
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          )}
        </div>
        {running ? (
          <Progress
            aria-hidden="true"
            value={counts.total === 0 ? 0 : (counts.settled / counts.total) * 100}
            className="h-1.5"
          />
        ) : counts.failed > 0 ? (
          <p className="text-xs text-destructive">
            {t('components.workspace.cleanup.done.failedLine', "{{count}} couldn't be deleted.", {
              count: counts.failed,
              defaultValue_one: "{{count}} couldn't be deleted."
            })}
          </p>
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
