import React from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import type { ProjectBotRow } from '../listing/render-row'
import { getWorktreeVirtualRowTransform } from '../viewport/virtual-rows'
import { getWorktreeCardSurfaceInsetDirect } from './indentation'

const LazyBotSidebarEntry = lazyWithPreload(
  () =>
    import('@/components/bots/sidebar/rows/BotSidebarEntry').then((module) => ({
      default: module.BotSidebarEntry
    })),
  { reloadKey: 'project-bot-sidebar-entry' }
)

const NOOP = (): void => {}

/** Renders a Project's built-in Project Bot (with its Home Chat and child threads) inside its Projects section. */
export function renderProjectBotVirtualRow(args: {
  row: ProjectBotRow
  vItem: VirtualItem
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  measureVirtualRowElement: (element: HTMLDivElement | null) => void
  onOpen?: () => void
}): React.JSX.Element {
  const {
    row,
    vItem,
    activeWorktreeId,
    activeWorkspaceExecutionHostId,
    measureVirtualRowElement,
    onOpen
  } = args
  const homeKey = folderWorkspaceKey(row.home.id)
  const physicalActiveId = activeWorktreeId ? physicalWorkspaceOf(activeWorktreeId) : null
  const isActive =
    physicalActiveId === homeKey &&
    (!activeWorkspaceExecutionHostId || activeWorkspaceExecutionHostId === row.bot.hostId)
  const surfaceInset = getWorktreeCardSurfaceInsetDirect(true, row.groupDepth)

  return (
    <div
      key={vItem.key}
      role="presentation"
      data-worktree-virtual-row
      data-worktree-virtual-row-key={String(vItem.key)}
      data-worktree-virtual-row-start={vItem.start}
      data-project-bot-row={row.bot.id}
      data-index={vItem.index}
      ref={measureVirtualRowElement}
      className="absolute left-0 right-0 top-0"
      style={{ transform: getWorktreeVirtualRowTransform(vItem.start, 0) }}
    >
      <div className="pr-2 pb-0.5" style={{ paddingLeft: surfaceInset + 4 }}>
        <LazyBotSidebarEntry.WithFallback
          fallback={<div className="h-6" aria-hidden="true" />}
          recoveryEnabled
          bot={row.bot}
          home={row.home}
          isActive={isActive}
          alwaysExpanded
          embeddedInProject
          onOpen={onOpen ?? NOOP}
        />
      </div>
    </div>
  )
}
