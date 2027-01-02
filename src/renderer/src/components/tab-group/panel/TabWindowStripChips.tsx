import React, { useMemo, useRef, useState } from 'react'
import { AppWindow, ArrowUpRight, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry, useAppStoreFields } from '@/store/use-app-store-keys'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  currentWindowKey,
  focusWindowByKey,
  useWindowOwnershipSnapshot,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import {
  moveTabWindowBack,
  splitWindowsChippedInGroup
} from '@/lib/workspace/ownership/tab-window-moves'
import { getTerminalTabActivityFlags } from '../../tab-bar/terminal-tabs/terminal-tab-activity-status'
import { collectTabGroupLayoutGroupIds } from '#shared/workspace-layout/tab-groups/tab-group-moves'
import type {
  WindowOwnershipSnapshot,
  WorkspaceSplitWindow
} from '#shared/window-ownership/window-claims'
import { getWorktreeIdFromHostIdentity } from '#shared/worktree/host-qualified-identity'
import { getEffectiveLayoutForWorktree } from '@/store/terminals/mounting/split-group-mount'

type ChipStatus = 'permission' | 'working' | null

function useSplitTabsStatus(tabIds: readonly string[]): ChipStatus {
  return useAppStoreFields(['agentStatusByPaneKey', 'agentStatusEpoch'], (state) => {
    let status: ChipStatus = null
    for (const tabId of tabIds) {
      const flags = getTerminalTabActivityFlags(
        state.agentStatusByPaneKey,
        state.agentStatusEpoch,
        tabId
      )
      if (flags?.hasPermission) {
        return 'permission'
      }
      if (flags?.hasLiveWorking) {
        status = 'working'
      }
    }
    return status
  })
}

// Each further chip needs about 180px more before whole labels leave room for the tabs.
function countOnlyClasses(chipCount: number): { whole: string; short: string } {
  if (chipCount === 1) {
    return { whole: '@max-[500px]/tab-strip:hidden', short: '@max-[500px]/tab-strip:inline' }
  }
  if (chipCount === 2) {
    return { whole: '@max-[680px]/tab-strip:hidden', short: '@max-[680px]/tab-strip:inline' }
  }
  return { whole: '@max-[860px]/tab-strip:hidden', short: '@max-[860px]/tab-strip:inline' }
}

const TabWindowStripChip = React.memo(function TabWindowStripChip({
  split,
  windowLabel,
  chipCount
}: {
  split: WorkspaceSplitWindow
  windowLabel: string
  chipCount: number
}): React.JSX.Element {
  const t = useTranslate()
  const status = useSplitTabsStatus(split.tabIds)
  const countOnly = countOnlyClasses(chipCount)
  const labelRef = useRef<HTMLSpanElement>(null)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const showWindow = (): void => {
    void focusWindowByKey(split.windowKey)
  }
  const moveBack = (): void => {
    moveTabWindowBack(split.windowKey).catch(() => {
      toast.error(t('tabWindow.moveBackFailed', 'Could not move the tabs back.'))
    })
  }
  const label = t('tabWindow.chip', '{{count}} tabs in {{window}}', {
    count: split.tabIds.length,
    window: windowLabel,
    defaultValue_one: '{{count}} tab in {{window}}'
  })

  return (
    <ContextMenu>
      <Tooltip
        open={tooltipOpen}
        // A chip that shows its label needs no tooltip.
        onOpenChange={(open) => setTooltipOpen(open && labelRef.current?.offsetParent === null)}
      >
        <TooltipTrigger asChild>
          <ContextMenuTrigger asChild>
            <button
              type="button"
              aria-label={label}
              data-tab-window-chip={split.windowKey}
              onClick={showWindow}
              className="titlebar-no-drag my-auto ml-1 inline-flex h-pill max-w-44 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-transparent bg-pill-hover-bg px-2 text-2xs font-medium leading-none text-tab-inactive-foreground transition-[color,background-color,opacity] hover:bg-pill-active-bg hover:text-tab-active-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [[data-unfocused-split-group]_&]:opacity-(--strip-unfocused-actions-opacity) [[data-unfocused-split-group]_&]:hover:opacity-100 [[data-unfocused-split-group]_&]:focus-visible:opacity-100 forced-colors:border-[ButtonText] forced-colors:focus-visible:outline-solid! forced-colors:focus-visible:outline-2! forced-colors:focus-visible:outline-offset-1! forced-colors:focus-visible:outline-[Highlight]!"
            >
              {status ? (
                <StatusIndicator status={status} showTooltip={false} />
              ) : (
                <AppWindow className="size-3 shrink-0" aria-hidden="true" />
              )}
              <span ref={labelRef} className={cn('truncate', countOnly.whole)}>
                {label}
              </span>
              <span className={cn('hidden', countOnly.short)}>{split.tabIds.length}</span>
            </button>
          </ContextMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <ContextMenuContent animation="none">
        <ContextMenuItem onSelect={showWindow}>
          <ArrowUpRight className="size-3.5" />
          {t('tabWindow.showWindow', 'Show Window')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={moveBack}>
          <Undo2 className="size-3.5" />
          {t('tabWindow.moveBack', 'Move Back')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
})

function ChippedSplitWindows({
  worktreeId,
  groupId
}: {
  worktreeId: string
  groupId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const snapshot = useWindowOwnershipSnapshot()
  const layout = useAppStoreEntry('layoutByWorktree', worktreeId)
  const groups = useAppStoreEntry('groupsByWorktree', worktreeId)
  const activeGroupId = useAppStoreEntry('activeGroupIdByWorktree', worktreeId)
  const hostId = useAppStore((state) => getResolvedExecutionHostIdForWorktree(state, worktreeId))
  // Same fallback the strips are drawn from, so a workspace without a stored layout still gets its chip.
  const visibleGroupIds = useMemo(
    () =>
      collectTabGroupLayoutGroupIds(
        getEffectiveLayoutForWorktree(
          worktreeId,
          { [worktreeId]: layout },
          { [worktreeId]: groups ?? [] },
          { [worktreeId]: activeGroupId }
        )
      ),
    [worktreeId, layout, groups, activeGroupId]
  )
  const chipped = useMemo(
    () =>
      hostId
        ? splitWindowsChippedInGroup(
            snapshot,
            workspaceRefForRenderer(worktreeId, hostId),
            currentWindowKey(),
            groupId,
            visibleGroupIds
          )
        : [],
    [snapshot, hostId, worktreeId, groupId, visibleGroupIds]
  )
  if (chipped.length === 0) {
    return null
  }
  return (
    <>
      {chipped.map((split) => (
        <TabWindowStripChip
          key={split.windowKey}
          split={split}
          windowLabel={formatWindowLabel(split.windowKey, snapshot, t)}
          chipCount={chipped.length}
        />
      ))}
    </>
  )
}

function hasSplitEntryForWorkspace(snapshot: WindowOwnershipSnapshot, worktreeId: string): boolean {
  const split = snapshot.splitByWorkspace
  if (!split) {
    return false
  }
  const workspaceKey = workspaceRefForRenderer(worktreeId, null).workspaceKey
  return Object.keys(split).some(
    (identity) => getWorktreeIdFromHostIdentity(identity) === workspaceKey
  )
}

/** "1 tab in Window 4" at the end of a strip whose tabs were moved to tab windows. */
export function TabWindowStripChips({
  worktreeId,
  groupId
}: {
  worktreeId: string
  groupId: string
}): React.JSX.Element | null {
  const snapshot = useWindowOwnershipSnapshot()
  // Nothing past this check runs until this workspace has a tab in a tab window.
  if (!hasSplitEntryForWorkspace(snapshot, worktreeId)) {
    return null
  }
  return <ChippedSplitWindows worktreeId={worktreeId} groupId={groupId} />
}
