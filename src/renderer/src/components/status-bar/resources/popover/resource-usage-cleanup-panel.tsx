import React from 'react'
import { ChevronRight, Folder, Loader2, Terminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { WorkspaceSpaceCompactPanel } from '../../workspace-storage/WorkspaceSpaceCompactPanel'

const CLEANUP_CARD_CLS =
  'flex items-center justify-between gap-2.5 rounded-lg border border-border/80 bg-foreground/[0.035] px-3 py-2.5 dark:bg-foreground/[0.045]'

const CLEANUP_ICON_BOX_CLS =
  'flex size-7 shrink-0 items-center justify-center rounded-md bg-foreground/[0.06] text-foreground dark:bg-foreground/[0.09]'

const WARNING_PILL_CLS =
  'border border-status-warning-border bg-status-warning/15 text-status-warning-text hover:bg-status-warning/25 hover:text-status-warning-text dark:bg-status-warning/20 dark:hover:bg-status-warning/30'

export function OrphanTerminalsBanner({
  orphanCount,
  endingOrphans,
  onEndOrphans,
  onOpenCleanup,
  t = translate
}: {
  orphanCount: number
  endingOrphans: boolean
  onEndOrphans: () => Promise<void>
  onOpenCleanup: () => void
  t?: Translate
}): React.JSX.Element | null {
  if (orphanCount <= 0) {
    return null
  }
  const countLabel = t('resourceManager.cleanup.orphanCount', '{{count}} orphan terminals', {
    count: orphanCount,
    defaultValue_one: '{{count}} orphan terminal'
  })
  return (
    <div className="shrink-0 px-3 pt-2 pb-1">
      <div className="flex items-center justify-between gap-2 rounded-[7px] border border-status-warning-border bg-status-warning-background py-1.5 pr-2 pl-2.5">
        <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-status-warning-text">
          <Terminal className="size-3 shrink-0" aria-hidden />
          <span className="truncate">{countLabel}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="xs"
            className={cn('h-[22px] text-2xs', WARNING_PILL_CLS)}
            disabled={endingOrphans}
            onClick={() => void onEndOrphans()}
            aria-label={t(
              'resourceManager.endTerminalsWithNoTab',
              'End {{count}} terminals with no tab',
              {
                count: orphanCount,
                defaultValue_one: 'End {{count}} terminal with no tab'
              }
            )}
          >
            {endingOrphans ? (
              <>
                <Loader2 className="size-3 animate-spin" aria-hidden />
                {t('resourceManager.pty.ending', 'Ending…')}
              </>
            ) : (
              t('resourceManager.pty.endAll', 'End all')
            )}
          </Button>
          <Button
            variant="secondary-pill"
            size="xs"
            className="h-[22px] text-2xs"
            onClick={onOpenCleanup}
          >
            {t('resourceManager.cleanup.tab', 'Cleanup')}
            <ChevronRight className="size-3" aria-hidden />
          </Button>
        </div>
      </div>
    </div>
  )
}

export function ResourceUsageCleanupPanel({
  orphanCount,
  endingOrphans,
  actionError,
  onEndOrphans,
  onOpenWorkspaceCleanup,
  onOpenSpaceResults,
  t = translate
}: {
  orphanCount: number
  endingOrphans: boolean
  actionError: string | null
  onEndOrphans: () => Promise<void>
  onOpenWorkspaceCleanup: () => void
  onOpenSpaceResults: () => void
  t?: Translate
}): React.JSX.Element {
  const hasOrphans = orphanCount > 0
  return (
    <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
      {actionError && (
        <p role="alert" className="text-xs text-destructive">
          {actionError}
        </p>
      )}
      <div
        className={cn(
          CLEANUP_CARD_CLS,
          hasOrphans &&
            'border-status-warning-border bg-status-warning-background dark:bg-status-warning-background'
        )}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className={cn(
              CLEANUP_ICON_BOX_CLS,
              hasOrphans &&
                'bg-status-warning/15 text-status-warning-text dark:bg-status-warning/20'
            )}
          >
            <Terminal className="size-3.5" aria-hidden />
          </div>
          <div className="flex min-w-0 flex-col gap-0.5">
            <span
              className={cn(
                'truncate text-xs font-medium text-foreground',
                hasOrphans && 'text-status-warning-text'
              )}
            >
              {hasOrphans
                ? t('resourceManager.cleanup.orphanCount', '{{count}} orphan terminals', {
                    count: orphanCount,
                    defaultValue_one: '{{count}} orphan terminal'
                  })
                : t('resourceManager.cleanup.orphanTitle', 'Orphan terminals')}
            </span>
            <span className="truncate text-2xs text-muted-foreground">
              {hasOrphans
                ? t('resourceManager.cleanup.orphanActiveSub', 'Running with no open tab')
                : t('resourceManager.cleanup.orphanEmptySub', 'No orphan terminals')}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            variant={hasOrphans ? 'ghost' : 'secondary-pill'}
            size="xs"
            className={cn('h-[22px] text-2xs', hasOrphans && WARNING_PILL_CLS)}
            disabled={!hasOrphans || endingOrphans}
            onClick={() => void onEndOrphans()}
            aria-label={
              hasOrphans
                ? t(
                    'resourceManager.endTerminalsWithNoTab',
                    'End {{count}} terminals with no tab',
                    {
                      count: orphanCount,
                      defaultValue_one: 'End {{count}} terminal with no tab'
                    }
                  )
                : undefined
            }
          >
            {endingOrphans ? (
              <>
                <Loader2 className="size-3 animate-spin" aria-hidden />
                {t('resourceManager.pty.ending', 'Ending…')}
              </>
            ) : (
              t('resourceManager.pty.endAll', 'End all')
            )}
          </Button>
        </div>
      </div>

      <div className={CLEANUP_CARD_CLS}>
        <div className="flex min-w-0 items-center gap-2.5">
          <div className={CLEANUP_ICON_BOX_CLS}>
            <Folder className="size-3.5" aria-hidden />
          </div>
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-xs font-medium text-foreground">
              {t('resourceManager.cleanup.workspacesTitle', 'Workspaces')}
            </span>
            <span className="truncate text-2xs text-muted-foreground">
              {t('resourceManager.cleanup.workspacesSub', 'Remove merged or stale worktrees')}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            variant="secondary-pill"
            size="xs"
            className="h-[22px] text-2xs"
            onClick={onOpenWorkspaceCleanup}
          >
            {t('resourceManager.cleanup.cleanUpAction', 'Clean up')}
            <ChevronRight className="size-3" aria-hidden />
          </Button>
        </div>
      </div>

      <WorkspaceSpaceCompactPanel onOpenFullPage={onOpenSpaceResults} />
    </div>
  )
}
