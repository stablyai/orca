import React, { useEffect, useState } from 'react'
import { AlertCircle, Check, InfoIcon } from 'lucide-react'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '@/components/status-bar/composition/status-bar-context-menu-policy'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getWorkspaceCleanupRunCounts,
  getWorkspaceCleanupRunPhase,
  useWorkspaceCleanupRunStore
} from './workspace-cleanup-run-store'
import { getWorkspaceCleanupChipFinishedLabel } from './workspace-cleanup-run-view'

const RING_RADIUS = 4.5
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
export const WORKSPACE_CLEANUP_CHIP_FINISH_HOLD_MS = 2700
export const WORKSPACE_CLEANUP_CHIP_FADE_MS = 300

function ProgressRing({ progress }: { progress: number }): React.JSX.Element {
  const clamped = Math.max(0, Math.min(1, progress))
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      className="size-3 shrink-0 -rotate-90 text-foreground"
      aria-hidden="true"
    >
      <circle
        cx="6"
        cy="6"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        className="opacity-25"
      />
      <circle
        cx="6"
        cy="6"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeDasharray={RING_CIRCUMFERENCE}
        strokeDashoffset={RING_CIRCUMFERENCE * (1 - clamped)}
      />
    </svg>
  )
}

/** Status-bar chip shown for the whole delete run; click toggles the progress card. */
export function WorkspaceCleanupStatusChip(): React.JSX.Element | null {
  const t = useTranslate()
  const run = useWorkspaceCleanupRunStore((s) => s.run)
  const minimized = useWorkspaceCleanupRunStore((s) => s.minimized)
  const setMinimized = useWorkspaceCleanupRunStore((s) => s.setMinimized)
  const dismissRun = useWorkspaceCleanupRunStore((s) => s.dismissRun)
  const dialogOpen = useAppStoreKey(
    'activeModal',
    (activeModal) => activeModal === 'workspace-cleanup'
  )
  const [fading, setFading] = useState(false)

  // Why: the open dialog already scans every row per update; a hidden chip must not scan them again.
  const shownRun = dialogOpen ? null : run
  const expanded = !minimized
  const running = shownRun !== null && getWorkspaceCleanupRunPhase(shownRun) === 'running'
  const counts = shownRun !== null ? getWorkspaceCleanupRunCounts(shownRun) : null
  const cleanFinish = minimized && !running && counts !== null && counts.failed === 0
  const runId = run?.id ?? null

  useEffect(() => {
    setFading(false)
    if (!cleanFinish || runId === null) {
      return
    }
    const fadeTimer = window.setTimeout(() => {
      setFading(true)
    }, WORKSPACE_CLEANUP_CHIP_FINISH_HOLD_MS)
    const dismissTimer = window.setTimeout(() => {
      dismissRun(runId)
    }, WORKSPACE_CLEANUP_CHIP_FINISH_HOLD_MS + WORKSPACE_CLEANUP_CHIP_FADE_MS)
    return () => {
      window.clearTimeout(fadeTimer)
      window.clearTimeout(dismissTimer)
    }
  }, [cleanFinish, runId, dismissRun])

  if (counts === null) {
    return null
  }

  const progressText = t('components.workspace.cleanup.runCard.progress', '{{done}}/{{total}}', {
    done: counts.deleted,
    total: counts.total
  })
  const runningTitle = t('components.workspace.cleanup.runCard.title', 'Deleting workspaces')
  const finishedTitle = getWorkspaceCleanupChipFinishedLabel(t, counts)
  const keptOnly = counts.failed === 0 && counts.deleted === 0 && counts.kept > 0
  const ariaLabel = running
    ? t(
        'components.workspace.cleanup.runCard.restoreAria',
        'Deleting workspaces {{done}}/{{total}}',
        {
          done: counts.deleted,
          total: counts.total
        }
      )
    : finishedTitle

  return (
    <>
      {/* Preserves the card's live status announcements at start and finish while minimized. */}
      {minimized ? (
        <span role="status" className="sr-only">
          {running ? runningTitle : finishedTitle}
        </span>
      ) : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-workspace-cleanup-chip=""
            data-fading={fading ? '' : undefined}
            aria-pressed={expanded}
            {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
            className={cn(
              '-ms-1 inline-flex h-[18px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-transparent bg-foreground/[0.06] px-1.5 text-muted-foreground transition-[color,background-color,border-color,opacity] duration-300 hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
              expanded &&
                'border-foreground/15 bg-foreground/[0.12] text-foreground hover:bg-foreground/[0.16]',
              fading && 'opacity-0'
            )}
            aria-label={ariaLabel}
            onClick={() => setMinimized(expanded)}
          >
            {running ? (
              <ProgressRing progress={counts.total === 0 ? 0 : counts.settled / counts.total} />
            ) : counts.failed > 0 ? (
              <AlertCircle
                className="size-3 shrink-0 text-status-warning-text"
                aria-hidden="true"
              />
            ) : keptOnly ? (
              <InfoIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
            ) : (
              <Check className="size-3 shrink-0 text-status-success" aria-hidden="true" />
            )}
            <span className="whitespace-nowrap text-2xs tabular-nums text-foreground">
              {progressText}
            </span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {running ? runningTitle : finishedTitle}
        </TooltipContent>
      </Tooltip>
    </>
  )
}
