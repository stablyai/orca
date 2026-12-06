import React from 'react'
import { ChevronLeft } from 'lucide-react'

import type { TaskPageComposerActionsModel } from '../../use-task-page-composer-actions'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { LinearIssueDisplayPopover } from './IssueDisplayPopover'
import type { LinearStagePreset } from './task-page-linear-issue-grouping'

export function TaskPageLinearIssueToolbar({
  model,
  stagePreset,
  onStagePresetChange,
  displayedCount,
  showEmptyColumns,
  onToggleShowEmptyColumns
}: {
  model: TaskPageComposerActionsModel
  stagePreset?: LinearStagePreset
  onStagePresetChange?: (preset: LinearStagePreset) => void
  displayedCount?: number
  showEmptyColumns?: boolean
  onToggleShowEmptyColumns?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const {
    setTaskResumeState,
    linearMode,
    linearViewMode,
    selectedLinearProject,
    setLinearProjectTab,
    selectedLinearCustomView,
    setSelectedLinearCustomView,
    setLinearProjectParentView,
    linearCustomViewsResult,
    openLinearCustomViewContext,
    activeLinearIssueContextLabel,
    orderedLinearIssues,
    pagedLinearIssues
  } = model

  const shownCount =
    displayedCount ??
    (linearViewMode === 'board' ? orderedLinearIssues.length : pagedLinearIssues.length)

  const showStagePresets =
    !activeLinearIssueContextLabel && linearMode === 'issues' && Boolean(onStagePresetChange)

  const presets: readonly { id: LinearStagePreset; label: string }[] = [
    { id: 'all', label: t('auto.components.TaskPage.linearPresetAll', 'All issues') },
    { id: 'active', label: t('auto.components.TaskPage.linearPresetActive', 'Active') },
    { id: 'backlog', label: t('auto.components.TaskPage.linearPresetBacklog', 'Backlog') }
  ]

  const pinnedCustomViews =
    linearMode === 'issues' || selectedLinearCustomView
      ? linearCustomViewsResult.items.filter((view) => view.model === 'issue').slice(0, 5)
      : []

  return (
    <div className="flex h-10 flex-none items-center justify-between gap-3 border-b border-border/60 rail-page-row-gutter">
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto scrollbar-sleek">
        {activeLinearIssueContextLabel ? (
          <>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => {
                if (selectedLinearProject) {
                  setLinearProjectTab('overview')
                  return
                }
                setSelectedLinearCustomView(null)
                setLinearProjectParentView(null)
                setTaskResumeState({ linearContext: undefined })
              }}
              aria-label={t('auto.components.TaskPage.f397d513e3', 'Back')}
            >
              <ChevronLeft className="size-3.5" />
            </Button>
            <span className="truncate text-xs font-medium text-foreground">
              {activeLinearIssueContextLabel}
            </span>
          </>
        ) : showStagePresets ? (
          <>
            {presets.map((preset) => {
              const active = !selectedLinearCustomView && (stagePreset ?? 'all') === preset.id
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setSelectedLinearCustomView(null)
                    onStagePresetChange?.(preset.id)
                  }}
                  className={cn(
                    'h-7 shrink-0 cursor-pointer rounded-md px-2.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                    active
                      ? 'bg-accent text-accent-foreground'
                      : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
                  )}
                >
                  {preset.label}
                </button>
              )
            })}
            {pinnedCustomViews.length > 0 ? (
              <span className="mx-1 h-3.5 w-px shrink-0 bg-border/70" aria-hidden="true" />
            ) : null}
            {pinnedCustomViews.map((view) => {
              const active = selectedLinearCustomView?.id === view.id
              return (
                <button
                  key={view.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => openLinearCustomViewContext(view)}
                  className={cn(
                    'max-w-[180px] h-7 shrink-0 cursor-pointer truncate rounded-md px-2.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                    active
                      ? 'bg-accent text-accent-foreground'
                      : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
                  )}
                >
                  {view.name}
                </button>
              )
            })}
          </>
        ) : (
          <div className="min-w-0 text-xs font-medium text-muted-foreground">
            {linearMode === 'in-orca'
              ? t('auto.components.TaskPage.linearModeHasWorktree', 'Has Workspace')
              : t('auto.components.TaskPage.60f68a2ef4', 'Linear issues')}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <span className="text-2xs text-muted-foreground">
          {t('auto.components.TaskPage.shownCount', '{{count}} shown', {
            count: shownCount,
            defaultValue_one: '{{count}} shown'
          })}
        </span>
        <LinearIssueDisplayPopover
          model={model}
          showEmptyColumns={showEmptyColumns ?? true}
          onToggleShowEmptyColumns={onToggleShowEmptyColumns ?? (() => {})}
        />
      </div>
    </div>
  )
}
