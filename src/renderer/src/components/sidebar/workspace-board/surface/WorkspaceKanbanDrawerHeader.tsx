import React from 'react'
import { LogIn, SquareArrowOutUpRight, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isMac } from '@/app-shell/chrome/app-window-chrome'
import type { WorkspaceStatusDefinition } from '../../../../../../shared/worktree/types'
import SidebarFilter from '../../worktree-list/controls/SidebarFilter'
import WorkspaceKanbanSearchField from '../search/WorkspaceKanbanSearchField'
import WorkspaceKanbanSettingsMenu from './WorkspaceKanbanSettingsMenu'
import { useTranslate } from '@/i18n/use-translate'

type WorkspaceKanbanDrawerHeaderProps = {
  selectedCount: number
  query: string
  isFiltering: boolean
  isTooLarge: boolean
  matchCount: number
  totalCount: number
  onQueryChange: (query: string) => void
  onClearQuery: () => void
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  syncTaskStatusFromWorkspaceBoard: boolean
  onSyncTaskStatusFromWorkspaceBoardChange: (enabled: boolean) => void
  onRenameStatus: (statusId: string, label: string) => void
  onChangeStatusColor: (statusId: string, color: string) => void
  onChangeStatusIcon: (statusId: string, icon: string) => void
  onMoveStatus: (statusId: string, direction: -1 | 1) => void
  onRemoveStatus: (statusId: string) => void
  onAddStatus: () => void
  onFilterMenuOpenChange: (open: boolean) => void
  onPopOut?: () => void
  onMoveBack?: () => void
  standalone?: boolean
  onClose: () => void
}

export default function WorkspaceKanbanDrawerHeader({
  selectedCount,
  query,
  isFiltering,
  isTooLarge,
  matchCount,
  totalCount,
  onQueryChange,
  onClearQuery,
  workspaceStatuses,
  syncTaskStatusFromWorkspaceBoard,
  onSyncTaskStatusFromWorkspaceBoardChange,
  onRenameStatus,
  onChangeStatusColor,
  onChangeStatusIcon,
  onMoveStatus,
  onRemoveStatus,
  onAddStatus,
  onFilterMenuOpenChange,
  onPopOut,
  onMoveBack,
  standalone = false,
  onClose
}: WorkspaceKanbanDrawerHeaderProps): React.JSX.Element {
  const t = useTranslate()
  const titleText = t(
    'auto.components.sidebar.WorkspaceKanbanDrawerHeader.c6a77ab0f4',
    'Workspace board'
  )
  const selectedBadge =
    selectedCount > 1 ? (
      <span className="rounded-full bg-worktree-sidebar-accent px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
        {t(
          'auto.components.sidebar.WorkspaceKanbanDrawerHeader.selectedCount',
          '{{count}} selected',
          { count: selectedCount, defaultValue_one: '{{count}} selected' }
        )}
      </span>
    ) : null

  if (standalone) {
    return (
      <div
        className="flex shrink-0 items-center justify-between gap-2 border-b border-worktree-sidebar-border py-2.5 select-none [-webkit-app-region:drag]"
        style={{
          paddingLeft: isMac
            ? 'calc(var(--mac-traffic-lights-width, 72px) + 12px)'
            : 'calc(var(--window-controls-leading-width, 0px) + 16px)',
          paddingRight: isMac ? '12px' : 'calc(var(--window-controls-width, 0px) + 12px)'
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="flex shrink-0 items-center gap-2 text-sm font-semibold text-foreground">
            <span>{titleText}</span>
            {selectedBadge}
          </h2>
          <div className="titlebar-no-drag">
            <WorkspaceKanbanSearchField
              query={query}
              isFiltering={isFiltering}
              isTooLarge={isTooLarge}
              matchCount={matchCount}
              totalCount={totalCount}
              onQueryChange={onQueryChange}
              onClear={onClearQuery}
              onClose={onClose}
            />
          </div>
        </div>
        <div className="titlebar-no-drag flex shrink-0 items-center gap-1">
          <SidebarFilter
            preserveWorkspaceBoardOpen
            tooltipSide="bottom"
            contentSide="bottom"
            onMenuOpenChange={onFilterMenuOpenChange}
          />
          <WorkspaceKanbanSettingsMenu
            workspaceStatuses={workspaceStatuses}
            syncTaskStatusFromWorkspaceBoard={syncTaskStatusFromWorkspaceBoard}
            onSyncTaskStatusFromWorkspaceBoardChange={onSyncTaskStatusFromWorkspaceBoardChange}
            onRenameStatus={onRenameStatus}
            onChangeStatusColor={onChangeStatusColor}
            onChangeStatusIcon={onChangeStatusIcon}
            onMoveStatus={onMoveStatus}
            onRemoveStatus={onRemoveStatus}
            onAddStatus={onAddStatus}
          />
          {onMoveBack ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t(
                    'window.workspaceHeader.moveBackToMain',
                    'Move back to main window'
                  )}
                  onClick={onMoveBack}
                >
                  <LogIn className="size-3.5 rotate-180" aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={4}>
                {t('window.workspaceHeader.moveBackToMain', 'Move back to main window')}
              </TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <>
      <SheetHeader className="border-b border-worktree-sidebar-border px-4 py-3 pr-32">
        {/* SheetTitle renders the aria-labelledby h2; the input must be its sibling for valid markup. */}
        <div className="flex items-center gap-2 pr-6">
          <SheetTitle className="flex shrink-0 items-center gap-2 text-sm">
            <span>{titleText}</span>
            {selectedBadge}
          </SheetTitle>
          <WorkspaceKanbanSearchField
            query={query}
            isFiltering={isFiltering}
            isTooLarge={isTooLarge}
            matchCount={matchCount}
            totalCount={totalCount}
            onQueryChange={onQueryChange}
            onClear={onClearQuery}
            onClose={onClose}
          />
        </div>
        <SheetDescription className="sr-only">
          {t(
            'auto.components.sidebar.WorkspaceKanbanDrawerHeader.e1a34450fc',
            'Organize workspaces by status and open workspace cards.'
          )}
        </SheetDescription>
      </SheetHeader>

      <div className="absolute right-3 top-2.5 flex items-center gap-1">
        <SidebarFilter
          preserveWorkspaceBoardOpen
          tooltipSide="top"
          contentSide="bottom"
          onMenuOpenChange={onFilterMenuOpenChange}
        />
        <WorkspaceKanbanSettingsMenu
          workspaceStatuses={workspaceStatuses}
          syncTaskStatusFromWorkspaceBoard={syncTaskStatusFromWorkspaceBoard}
          onSyncTaskStatusFromWorkspaceBoardChange={onSyncTaskStatusFromWorkspaceBoardChange}
          onRenameStatus={onRenameStatus}
          onChangeStatusColor={onChangeStatusColor}
          onChangeStatusIcon={onChangeStatusIcon}
          onMoveStatus={onMoveStatus}
          onRemoveStatus={onRemoveStatus}
          onAddStatus={onAddStatus}
        />
        {onPopOut ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t('workspaceBoard.popOut', 'Pop out to new window')}
                onClick={onPopOut}
              >
                <SquareArrowOutUpRight className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t('workspaceBoard.popOut', 'Pop out to new window')}
            </TooltipContent>
          </Tooltip>
        ) : null}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('auto.components.sidebar.WorkspaceKanbanDrawerHeader.f369f5c5a3', 'Close')}
          onClick={onClose}
        >
          <X className="size-3.5" />
        </Button>
      </div>
    </>
  )
}
