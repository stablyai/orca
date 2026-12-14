import React, { useMemo } from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { AlertCircle, ArrowUpRight, CheckCircle2, FolderTree, LogIn } from 'lucide-react'
import { toast } from 'sonner'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { RepoIconGlyph } from '@/components/repo/repo-icon'
import { RepoMark } from '@/components/repo/RepoMark'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  WINDOW_MARKER_ROW_SURFACE_CLASS_NAME,
  WindowMarkerBadge
} from '@/components/window-ownership/WindowMarkerBadge'
import { useTranslate } from '@/i18n/use-translate'
import { preventSecondaryMenuSelection } from '@/components/ui/prevent-secondary-menu-selection'
import { isMacUserAgent } from '@/app-shell/platform/user-agent-platform'
import { cn } from '@/lib/class-names'
import {
  focusWindowByKey,
  releaseWindowItem
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type {
  ProjectWindowMarkerRow,
  ProjectWindowMarkerWorktreeRef
} from '../../../../../../shared/sidebar-list/row-types'
import { selectWorktreeActivityStatus } from '../../workspace-card/activity/use-worktree-activity-status'
import { getVirtualRowTransform } from '../viewport/virtual-rows'
import {
  getProjectGroupHeaderPaddingLeft,
  WORKTREE_SECTION_HEADER_PADDING_LEFT
} from './indentation'
import { getWorktreeOptionId } from './option-dom'

type ProjectAggregateCounts = {
  readonly needsYou: number
  readonly failed: number
  readonly working: number
  readonly done: number
}

export function isMacControlClick(
  event: Pick<React.MouseEvent, 'ctrlKey' | 'metaKey'>,
  isMac: boolean
): boolean {
  return isMac && event.ctrlKey && !event.metaKey
}

function readAggregateStatusSliceInputs(state: AppState): readonly unknown[] {
  return [
    state.agentStatusByPaneKey,
    state.agentStatusEpoch,
    state.tabsByWorktree,
    state.browserTabsByWorktree,
    state.unifiedTabsByWorktree,
    state.structuredChatSleptAtByPaneKey,
    state.ptyIdsByTabId,
    state.runtimePaneTitlesByTabId,
    state.terminalLayoutsByTabId,
    state.paneForegroundAgentByPaneKey,
    state.wslHostStatuses,
    state.repos,
    selectWorktreesByRepo(state),
    state.migrationUnsupportedByPtyId,
    state.runtimeAgentOrchestrationByPaneKey,
    state.runtimeEnvironments
  ]
}

function sameSliceInputs(left: readonly unknown[], right: readonly unknown[]): boolean {
  for (let i = 0; i < left.length; i += 1) {
    if (!Object.is(left[i], right[i])) {
      return false
    }
  }
  return true
}

function summarizeProjectWindowCounts(
  state: AppState,
  worktreeRefs: readonly ProjectWindowMarkerWorktreeRef[]
): string {
  if (worktreeRefs.length === 0) {
    return '0:0:0:0'
  }
  let needsYou = 0
  let failed = 0
  let working = 0
  let done = 0
  for (let i = 0; i < worktreeRefs.length; i += 1) {
    const ref = worktreeRefs[i]
    const status = selectWorktreeActivityStatus(state, ref.worktreeId, ref.hostId)
    if (status === 'permission') {
      needsYou += 1
    } else if (status === 'failed') {
      failed += 1
    } else if (status === 'working' || status === 'monitoring') {
      working += 1
    } else if (status === 'done') {
      done += 1
    }
  }
  return `${needsYou}:${failed}:${working}:${done}`
}

// Memoize on narrow status-input slices so unrelated store writes return in O(1) without scanning worktreeRefs.
export function createProjectAggregateCountsSelector(
  worktreeRefs: readonly ProjectWindowMarkerWorktreeRef[]
): (state: AppState) => string {
  if (worktreeRefs.length === 0) {
    return () => '0:0:0:0'
  }
  let prevInputs: readonly unknown[] | null = null
  let prevEncoded = '0:0:0:0'
  return (state: AppState): string => {
    const nextInputs = readAggregateStatusSliceInputs(state)
    if (prevInputs !== null && sameSliceInputs(prevInputs, nextInputs)) {
      return prevEncoded
    }
    prevInputs = nextInputs
    prevEncoded = summarizeProjectWindowCounts(state, worktreeRefs)
    return prevEncoded
  }
}

function parseProjectAggregateCounts(encoded: string): ProjectAggregateCounts {
  const [needsYou, failed, working, done] = encoded.split(':').map((value) => Number(value) || 0)
  return { needsYou, failed, working, done }
}

function ProjectWindowAggregateStatus({
  worktreeRefs
}: {
  readonly worktreeRefs: readonly ProjectWindowMarkerWorktreeRef[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const selectEncoded = useMemo(
    () => createProjectAggregateCountsSelector(worktreeRefs),
    [worktreeRefs]
  )
  // Primitive string key avoids re-rendering the row unless an aggregate count actually changes.
  const encoded = useAppStore(selectEncoded)
  const counts = useMemo(() => parseProjectAggregateCounts(encoded), [encoded])

  const parts: React.JSX.Element[] = []
  if (counts.needsYou > 0) {
    parts.push(
      <span
        key="needs"
        className="inline-flex items-center gap-1 text-agent-question-text"
        data-project-marker-status="needs-you"
      >
        <AgentQuestionIcon className="size-3 shrink-0" />
        <span>
          {t('sidebar.windowMarker.aggregateNeedsYou', '{{count}} needs you', {
            count: counts.needsYou
          })}
        </span>
      </span>
    )
  }
  if (counts.failed > 0) {
    parts.push(
      <span
        key="failed"
        className="inline-flex items-center gap-1 text-destructive"
        data-project-marker-status="failed"
      >
        <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
        <span>
          {t('sidebar.windowMarker.aggregateFailed', '{{count}} failed', {
            count: counts.failed
          })}
        </span>
      </span>
    )
  }
  if (counts.working > 0) {
    parts.push(
      <span
        key="working"
        className="inline-flex items-center gap-1 text-agent-working-text"
        data-project-marker-status="working"
      >
        <AgentWorkingSpinner size={10} />
        <span>
          {t('sidebar.windowMarker.aggregateWorking', '{{count}} working', {
            count: counts.working
          })}
        </span>
      </span>
    )
  }
  if (parts.length === 0 && counts.done > 0) {
    parts.push(
      <span
        key="done"
        className="inline-flex items-center gap-1 text-status-success"
        data-project-marker-status="done"
      >
        <CheckCircle2 className="size-3 shrink-0" aria-hidden="true" />
        <span>
          {t('sidebar.windowMarker.aggregateDone', '{{count}} done', {
            count: counts.done
          })}
        </span>
      </span>
    )
  }

  if (parts.length === 0) {
    return null
  }

  return (
    <div
      data-project-window-aggregate-status=""
      className="flex min-w-0 items-center gap-1.5 truncate pl-[22px] text-3xs font-normal leading-3.5 text-muted-foreground"
    >
      {parts.map((part, index) => (
        <React.Fragment key={part.key ?? index}>
          {index > 0 ? (
            <span className="text-muted-foreground/50" aria-hidden="true">
              ·
            </span>
          ) : null}
          {part}
        </React.Fragment>
      ))}
    </div>
  )
}

export const ProjectWindowMarkerRowView = React.memo(function ProjectWindowMarkerRowView({
  row
}: {
  readonly row: ProjectWindowMarkerRow
}): React.JSX.Element {
  const t = useTranslate()

  const handleFocusWindow = (): void => {
    void focusWindowByKey(row.windowKey).catch((error: unknown) => {
      console.warn('[ownership] Focus project window failed:', error)
    })
  }

  const handleMoveBack = (): void => {
    void releaseWindowItem(row.windowKey).catch((error: unknown) => {
      toast.error(
        error instanceof Error
          ? error.message
          : t('sidebar.windowMenu.moveBackFailed', 'Could not move project back to main window.')
      )
    })
  }

  const paddingLeft =
    row.projectGroupDepth !== undefined
      ? getProjectGroupHeaderPaddingLeft(row.projectGroupDepth)
      : WORKTREE_SECTION_HEADER_PADDING_LEFT

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          id={getWorktreeOptionId(row.key)}
          role="option"
          aria-selected={false}
          tabIndex={0}
          data-project-window-marker={row.windowKey}
          data-project-window-repo-id={row.repoId}
          data-window-number={row.windowNumber}
          className={cn(
            'mx-1 flex min-h-8 cursor-pointer flex-col justify-center gap-1 rounded-lg border border-transparent py-1.5 pr-2 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring',
            WINDOW_MARKER_ROW_SURFACE_CLASS_NAME
          )}
          style={{ paddingLeft: Math.max(8, paddingLeft - 4) }}
          onPointerDown={preventSecondaryMenuSelection}
          onClick={(event) => {
            if (isMacControlClick(event, isMacUserAgent())) {
              return
            }
            handleFocusWindow()
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              handleFocusWindow()
            }
          }}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <div
              data-window-marker-avatar=""
              className="flex size-4 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground"
            >
              {row.repo?.badgeColor ? (
                <RepoMark repo={row.repo} size="md" />
              ) : row.repo ? (
                <RepoIconGlyph
                  repoIcon={row.repo.repoIcon}
                  className="size-4"
                  iconClassName="size-3.5"
                />
              ) : (
                <FolderTree className="size-3" aria-hidden="true" />
              )}
            </div>
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <span className="truncate text-[13px] font-normal leading-4">{row.label}</span>
              {row.hostContextLabel ? (
                <span className="shrink-0 truncate text-3xs font-normal text-muted-foreground">
                  · {row.hostContextLabel}
                </span>
              ) : null}
            </div>
            <WindowMarkerBadge windowKey={row.windowKey} variant="icon" />
          </div>
          <ProjectWindowAggregateStatus worktreeRefs={row.worktreeRefs} />
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={handleFocusWindow}>
          <ArrowUpRight className="size-3.5" />
          {t('sidebar.windowMenu.showWindow', 'Show Window')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={handleMoveBack}>
          <LogIn className="size-3.5 rotate-180" />
          {t('sidebar.windowMenu.moveBackToMainWindow', 'Move Back to Main Window')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
})

export function renderProjectWindowMarkerVirtualRow(args: {
  readonly row: ProjectWindowMarkerRow
  readonly vItem: VirtualItem
  readonly measureVirtualRowElement: (element: HTMLDivElement | null) => void
}): React.JSX.Element {
  const { row, vItem, measureVirtualRowElement } = args
  return (
    <div
      key={vItem.key}
      role="presentation"
      data-worktree-virtual-row
      data-worktree-virtual-row-key={String(vItem.key)}
      data-worktree-virtual-row-start={vItem.start}
      data-index={vItem.index}
      ref={measureVirtualRowElement}
      className="absolute left-0 right-0 top-0 py-0.5"
      style={{ transform: getVirtualRowTransform(vItem.start) }}
    >
      <ProjectWindowMarkerRowView row={row} />
    </div>
  )
}
