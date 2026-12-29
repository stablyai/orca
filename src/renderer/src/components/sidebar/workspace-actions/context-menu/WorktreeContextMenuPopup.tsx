import { useState } from 'react'
import {
  WorktreeMoveToHostMenuItem,
  type WorktreeHostMoveRequest
} from '../host-move/WorktreeMoveToHostMenuItem'
import { WorktreeMoveToHostDialog } from '../host-move/WorktreeMoveToHostDialog'
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import { DropdownMenuPointAnchor } from '@/components/ui/dropdown-menu-point-anchor'
import { Bell, BellOff, Pencil, Pin, PinOff, Unlink } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { WorktreeRowOpenInSubMenu } from '../open/WorktreeRowOpenInSubMenu'
import { WorktreeDeveloperMenu } from '../open/WorktreeDeveloperMenu'
import { WorkspaceSleepMenuItems } from '../sleep/WorkspaceSleepMenuItems'
import { WorkspaceVmLifecycleMenuItems } from '../sleep/WorkspaceVmLifecycleMenuItems'
import { useTranslate } from '@/i18n/use-translate'
import type { WorktreeContextMenuModel } from './use-worktree-context-menu-model'
import { WorktreeStatusMenuItems } from '../../workspace-status/presentation/WorktreeStatusMenuItems'
import { WorktreeWslHostStartMenuItem } from '../../workspace-card/host/WorktreeWslHostStartMenuItem'
import { WorktreeContextMenuOverlays } from './WorktreeContextMenuOverlays'
import { WorktreeNotificationMuteMenuItem } from './WorktreeNotificationMuteMenuItem'
import { WorktreeWindowMenuItems } from './WorktreeWindowMenuItems'
import { WorktreeBatchWindowMenuItems } from './WorktreeBatchWindowMenuItems'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import type { WorkspaceWindowClaim } from '../../../../../../shared/window-ownership/window-claims'
import type { WindowMoveDestinationsResult } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import {
  WslMoveFolderWorkspaceMenuItem,
  WslMoveProjectMenuItem
} from '@/components/wsl-move/WslMoveProjectMenuItem'
import { WorktreeContextMenuDeleteItems } from './WorktreeContextMenuDeleteItems'
import {
  WorktreeCopySubMenu,
  WorktreeLineageSubMenu,
  WorktreeProjectGroupSubMenu
} from './WorktreeContextMenuSubMenus'
import { shouldRevealWorktreeDeveloperMenu } from './worktree-context-menu-policy'
import { WorktreeHandToBotMenuItem } from '@/components/bots/hand-to-bot/WorktreeHandToBotMenuItem'
import {
  shouldShowWorktreeContextMenuDeleteShortcut,
  useWorktreeContextMenuDeleteShortcut
} from './use-worktree-context-menu-delete-shortcut'
import { AgentRowAwareMenuContent } from './AgentRowMenuItems'
import type { AgentRowMenuTarget } from './agent-row-menu-target'

export function WorktreeContextMenuPopup({
  model,
  openedFromAgentRow,
  agentPaneKey,
  agentRow,
  openedFromKeyboard,
  workspaceClaim,
  windowDestinations,
  windowMarker,
  onMenuOpenChange
}: {
  model: WorktreeContextMenuModel
  openedFromAgentRow: boolean
  /** The agent row the menu opened from, when it names a pane. */
  agentPaneKey: string | null
  agentRow: AgentRowMenuTarget | null
  openedFromKeyboard: boolean
  workspaceClaim: WorkspaceWindowClaim | null
  windowDestinations: WindowMoveDestinationsResult | null
  windowMarker: boolean
  onMenuOpenChange: (open: boolean) => void
}): React.JSX.Element {
  // Lives beside the menu: the confirm stays open after the menu closes.
  const [hostMove, setHostMove] = useState<WorktreeHostMoveRequest | null>(null)
  const {
    activeContextWorktrees,
    batchDeleteWorktrees,
    contentClassName,
    contextDeletePending,
    contextMenuOpenedAtRef,
    contextWorkspaceStatus,
    deletingContext,
    deletingSubtree,
    developerMenuRevealed,
    folderWorkspaceId,
    handleAssignWorkspaceStatus,
    handleCloseAutoFocus,
    handleCloseTerminals,
    handleDelete,
    handleRemoveParentLink,
    handleRename,
    handleSleepSubtree,
    handleSleepSubtreeWithVm,
    handleTogglePin,
    handleToggleRead,
    showsUnread,
    hasAnyContextLineage,
    isDeleting,
    isMultiContext,
    lineageDescendantCount,
    menuOpen,
    menuPoint,
    repo,
    sleepLabel,
    sleepableWorktrees,
    subtreeSleepableWorktrees,
    suppressOpeningPointerEvent,
    threadDeleteCount,
    worktree,
    workspaceStatuses
  } = model
  const t = useTranslate()
  const markerMenu = windowMarker && !isMultiContext
  // Closing its threads takes a "No project" card away, so it is not pinned or filed.
  const isThreadHome = !isMultiContext && isThreadHomeWorktree(worktree)
  // The folder that older threads share holds several of them, so only a thread of its own is deleted.
  const deletable = !isThreadHome || threadDeleteCount > 0
  useWorktreeContextMenuDeleteShortcut({
    enabled:
      menuOpen &&
      !openedFromAgentRow &&
      !markerMenu &&
      deletable &&
      !contextDeletePending &&
      shouldShowWorktreeContextMenuDeleteShortcut({
        isMultiContext,
        worktree,
        batchDeleteCount: batchDeleteWorktrees.length + threadDeleteCount
      }),
    onDelete: handleDelete
  })
  const sleepItems = (
    <WorkspaceSleepMenuItems
      isMultiContext={isMultiContext}
      sleepLabel={sleepLabel}
      sleepDisabled={deletingContext || sleepableWorktrees.length === 0}
      descendantCount={lineageDescendantCount}
      subtreeSleepDisabled={deletingSubtree || subtreeSleepableWorktrees.length === 0}
      onSleep={handleCloseTerminals}
      onSleepSubtree={handleSleepSubtree}
    />
  )

  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={onMenuOpenChange} modal={false}>
        <DropdownMenuPointAnchor {...menuPoint} />
        <AgentRowAwareMenuContent
          agentRow={agentRow}
          worktreeId={worktree.id}
          openedFromKeyboard={openedFromKeyboard}
          onClose={() => onMenuOpenChange(false)}
          className={cn('min-w-52', contentClassName)}
          sideOffset={0}
          align="start"
          onPointerUpCapture={suppressOpeningPointerEvent}
          onPointerDownCapture={(event) => {
            if (event.button === 0) {
              contextMenuOpenedAtRef.current = null
            }
          }}
          onMouseUpCapture={suppressOpeningPointerEvent}
          onClickCapture={suppressOpeningPointerEvent}
          onCloseAutoFocus={handleCloseAutoFocus}
        >
          {markerMenu ? (
            workspaceClaim ? (
              <WorktreeWindowMenuItems
                claim={workspaceClaim}
                resolved={windowDestinations}
                disabled={isDeleting}
                windowMarker
              />
            ) : null
          ) : (
            <>
              {/* Why: the highlighted card already names a single worktree. */}
              {isMultiContext && (
                <DropdownMenuLabel>
                  {t('auto.components.sidebar.WorktreeContextMenu.workspaceSection', 'Workspace')}
                </DropdownMenuLabel>
              )}
              {!isMultiContext && <WorktreeWslHostStartMenuItem worktreeId={worktree.id} />}
              {isMultiContext ? (
                sleepItems
              ) : (
                <WorkspaceVmLifecycleMenuItems
                  worktreeId={worktree.id}
                  hasSleepableActivity={sleepableWorktrees.length > 0}
                  disabled={
                    deletingContext ||
                    (deletingSubtree &&
                      subtreeSleepableWorktrees.some((target) => target.id !== worktree.id))
                  }
                  onSleep={handleCloseTerminals}
                  hasActiveDescendants={subtreeSleepableWorktrees.some(
                    (target) => target.id !== worktree.id
                  )}
                  onSleepSubtree={handleSleepSubtreeWithVm}
                  sleepItems={sleepItems}
                  replacesSleep={lineageDescendantCount === 0}
                />
              )}
              {!isMultiContext && (
                <DropdownMenuItem onSelect={handleToggleRead} disabled={isDeleting}>
                  {showsUnread ? <BellOff className="size-3.5" /> : <Bell className="size-3.5" />}
                  {showsUnread
                    ? t('auto.components.sidebar.WorktreeContextMenu.8dacff1fe0', 'Mark Read')
                    : t('auto.components.sidebar.WorktreeContextMenu.f50603c6b2', 'Mark Unread')}
                </DropdownMenuItem>
              )}
              {!isMultiContext && (
                <WorktreeNotificationMuteMenuItem worktreeId={worktree.id} disabled={isDeleting} />
              )}
              {!openedFromAgentRow && (
                <>
                  {deletable ? <WorktreeContextMenuDeleteItems model={model} /> : null}
                  <DropdownMenuSeparator />
                </>
              )}
              {!isMultiContext && (
                <>
                  <DropdownMenuItem onSelect={handleRename} disabled={isDeleting}>
                    <Pencil className="size-3.5" />
                    {t('auto.components.sidebar.WorktreeContextMenu.editDetails', 'Edit Details…')}
                  </DropdownMenuItem>
                  {isThreadHome ? null : (
                    <DropdownMenuItem onSelect={handleTogglePin} disabled={isDeleting}>
                      {worktree.isPinned ? (
                        <PinOff className="size-3.5" />
                      ) : (
                        <Pin className="size-3.5" />
                      )}
                      {worktree.isPinned
                        ? t('auto.components.sidebar.WorktreeContextMenu.697d0f6e1b', 'Unpin')
                        : t('auto.components.sidebar.WorktreeContextMenu.3baa7d6507', 'Pin')}
                    </DropdownMenuItem>
                  )}
                </>
              )}
              {isThreadHome ? null : (
                <WorktreeStatusMenuItems
                  contextWorkspaceStatus={contextWorkspaceStatus}
                  deletingContext={deletingContext}
                  isMultiContext={isMultiContext}
                  onAssignWorkspaceStatus={handleAssignWorkspaceStatus}
                  workspaceStatuses={workspaceStatuses}
                />
              )}
              {isMultiContext && (
                <WorktreeBatchWindowMenuItems
                  worktrees={activeContextWorktrees}
                  disabled={deletingContext}
                />
              )}
              {!isMultiContext && (
                <WorktreeHandToBotMenuItem worktree={worktree} disabled={isDeleting} />
              )}
              {!isMultiContext && (
                <>
                  <DropdownMenuSeparator />
                  {workspaceClaim ? (
                    <WorktreeWindowMenuItems
                      claim={workspaceClaim}
                      resolved={windowDestinations}
                      disabled={isDeleting}
                    />
                  ) : null}
                  <WorktreeRowOpenInSubMenu
                    worktree={worktree}
                    connectionId={repo?.connectionId ?? null}
                    disabled={isDeleting}
                  />
                  <WorktreeMoveToHostMenuItem
                    worktreeId={worktree.id}
                    folderWorkspaceId={folderWorkspaceId}
                    agentPaneKey={openedFromAgentRow ? agentPaneKey : null}
                    disabled={isDeleting}
                    onPick={setHostMove}
                  />
                  <WorktreeCopySubMenu model={model} />
                  <WorktreeLineageSubMenu model={model} />
                  <WorktreeProjectGroupSubMenu model={model} />
                  {folderWorkspaceId ? (
                    <WslMoveFolderWorkspaceMenuItem folderWorkspaceId={folderWorkspaceId} />
                  ) : repo ? (
                    // Why: the repo header's menu shows only when grouped by project (#53572).
                    <WslMoveProjectMenuItem repo={repo} />
                  ) : null}
                </>
              )}
              {isMultiContext && hasAnyContextLineage ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={handleRemoveParentLink} disabled={deletingContext}>
                    <Unlink className="size-3.5" />
                    {t(
                      'auto.components.sidebar.WorktreeContextMenu.579b1a8e61',
                      'Remove from Parent'
                    )}
                  </DropdownMenuItem>
                </>
              ) : null}
              {shouldRevealWorktreeDeveloperMenu({ developerMenuRevealed, isMultiContext }) ? (
                <>
                  <DropdownMenuSeparator />
                  <WorktreeDeveloperMenu worktreeId={worktree.id} disabled={isDeleting} />
                </>
              ) : null}
            </>
          )}
        </AgentRowAwareMenuContent>
      </DropdownMenu>
      <WorktreeContextMenuOverlays model={model} />
      <WorktreeMoveToHostDialog request={hostMove} onClose={() => setHostMove(null)} />
    </>
  )
}
