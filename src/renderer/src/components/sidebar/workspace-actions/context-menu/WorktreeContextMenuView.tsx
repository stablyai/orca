import { useId, useState } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { usePairedSleepRefusalHint } from '../sleep/use-paired-sleep-refusal'
import { Bell, BellOff, Pencil, Pin, PinOff, Unlink } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { WorktreeDeveloperMenu } from '../open/WorktreeDeveloperMenu'
import { WorkspaceSleepMenuItems } from '../sleep/WorkspaceSleepMenuItems'
import { CloudWorkspaceMenuItems } from '@/components/orca-cloud/CloudWorkspaceMenuItems'
import { useCloudWorkspace } from '@/lib/orca-cloud/orca-cloud-workspace-store'
import { prefetchCloudWorkspaceRecord } from '@/components/orca-cloud/use-cloud-workspace-record'
import { useIsCloudHostRow, usePrimeCloudRowBindings } from '@/lib/orca-cloud/cloud-host-rows'
import { getWorktreeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { WorktreeOpenInAndSshSubMenus } from '../cloud-ssh/WorktreeOpenInAndSshSubMenus'
import { WorkspaceVmLifecycleMenuItems } from '../sleep/WorkspaceVmLifecycleMenuItems'
import { WorktreeCloudTransferMenuItem } from './WorktreeCloudTransferMenuItem'
import { isEventTargetInsideCurrentTarget } from '../../workspace-card/controller/worktree-card-dom-events'
import { useTranslate } from '@/i18n/use-translate'
import type { WorktreeContextMenuModel } from './use-worktree-context-menu-model'
import { WorktreeStatusMenuItems } from '../../workspace-status/presentation/WorktreeStatusMenuItems'
import { WorktreeWslHostStartMenuItem } from '../../workspace-card/host/WorktreeWslHostStartMenuItem'
import { usePrimeCloudEnvironmentIds } from '@/lib/cloud-remote-desktop/cloud-environment-ids'
import { WorktreeContextMenuOverlays } from './WorktreeContextMenuOverlays'
import { WorktreeNotificationMuteMenuItem } from './WorktreeNotificationMuteMenuItem'
import { WslMovedWorkspaceUseHereMenuItem } from '@/components/wsl-move/WslMovedUseHereMenuItem'
import { WslMoveFolderWorkspaceMenuItem } from '@/components/wsl-move/WslMoveProjectMenuItem'
import { WorktreeContextMenuDeleteItems } from './WorktreeContextMenuDeleteItems'
import { useCloudWorkspaceActions } from '@/components/orca-cloud/use-cloud-workspace-actions'
import {
  WorktreeCopySubMenu,
  WorktreeLineageSubMenu,
  WorktreeProjectGroupSubMenu
} from './WorktreeContextMenuSubMenus'
import {
  WORKTREE_CONTEXT_MENU_SCOPE_ATTR,
  WorktreeContextMenuPortalScope,
  isFromWorkspaceAgentRow,
  isOwnedWorktreeContextMenuPortal,
  shouldIgnoreNestedWorktreeContextMenuScope,
  shouldRevealWorktreeDeveloperMenu,
  shouldUseNativeContextMenu
} from './worktree-context-menu-policy'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import { WorktreeHandToBotMenuItem } from '@/components/bots/hand-to-bot/WorktreeHandToBotMenuItem'

export default function WorktreeContextMenuView({ model }: { model: WorktreeContextMenuModel }) {
  const {
    children,
    contentClassName,
    contextMenuOpenedAtRef,
    contextWorkspaceStatus,
    deletingContext,
    deletingSubtree,
    developerMenuRevealed,
    effectiveSelectedWorktrees,
    folderWorkspaceId,
    handleAssignWorkspaceStatus,
    handleCloseAutoFocus,
    handleCloseTerminals,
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
    onContextMenuSelect,
    repo,
    scopeRef,
    setContextWorktrees,
    setDeveloperMenuRevealed,
    setMenuOpenState,
    setMenuPoint,
    sleepLabel,
    sleepableWorktrees,
    subtreeSleepableWorktrees,
    suppressOpeningPointerEvent,
    worktree,
    workspaceStatuses
  } = model
  const t = useTranslate()
  usePrimeCloudEnvironmentIds()
  usePrimeCloudRowBindings()
  // Paired rows too: a workspace opened here but created elsewhere is still cloud.
  const isCloud = useIsCloudHostRow(worktree)
  // LIFECYCLE-MATRIX: what this cloud workspace offers in its state (null off Orca Cloud).
  const cloudActions = useCloudWorkspaceActions(worktree.id)
  const sleepRefusedHint = usePairedSleepRefusalHint(worktree.id)
  // "Move to this computer" is capturing this cloud workspace: Sleep waits until it ends.
  const moving = useCloudWorkspace((s) => s.pending[worktree.id] === 'move')
  const portalScope = useId()
  const [openedFromAgentRow, setOpenedFromAgentRow] = useState(false)
  const sleepItems = (
    <WorkspaceSleepMenuItems
      isMultiContext={isMultiContext}
      sleepLabel={sleepLabel}
      sleepDisabled={deletingContext || moving || sleepableWorktrees.length === 0}
      descendantCount={lineageDescendantCount}
      subtreeSleepDisabled={deletingSubtree || subtreeSleepableWorktrees.length === 0}
      onSleep={handleCloseTerminals}
      onSleepSubtree={handleSleepSubtree}
      sleepRefusedHint={sleepRefusedHint}
    />
  )
  function openContextMenu(event: React.MouseEvent<HTMLDivElement>, fromPortal = false): void {
    event.preventDefault()
    contextMenuOpenedAtRef.current = Date.now()
    window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
    setDeveloperMenuRevealed(event.altKey)
    setOpenedFromAgentRow(fromPortal || isFromWorkspaceAgentRow(event.currentTarget, event.target))
    setContextWorktrees(
      fromPortal ? [worktree] : (onContextMenuSelect?.(event) ?? effectiveSelectedWorktrees)
    )
    const bounds = event.currentTarget.getBoundingClientRect()
    setMenuPoint({ x: event.clientX - bounds.left, y: event.clientY - bounds.top })
    setMenuOpenState(true)
  }
  return (
    <div
      ref={scopeRef}
      className="relative"
      {...{ [WORKTREE_CONTEXT_MENU_SCOPE_ATTR]: 'worktree' }}
      // The cloud menu's Share and link rows need the team's record: fetch it while the pointer is
      // on the row, so it's there when the menu opens (cached; a fresh one isn't fetched again).
      onPointerEnter={
        isCloud
          ? () =>
              void prefetchCloudWorkspaceRecord(
                worktree.id,
                getWorktreeExecutionHostId(worktree, repo ?? undefined)
              )
          : undefined
      }
      onContextMenuCapture={(event) => {
        if (
          !isEventTargetInsideCurrentTarget(event.currentTarget, event.target) ||
          shouldUseNativeContextMenu(event.target) ||
          shouldIgnoreNestedWorktreeContextMenuScope(event.currentTarget, event.target)
        ) {
          return
        }
        openContextMenu(event)
      }}
      onContextMenu={(event) => {
        // Portaled rows let the hover's selected-text Copy handler capture first.
        if (
          !event.defaultPrevented &&
          isOwnedWorktreeContextMenuPortal(event.target, portalScope)
        ) {
          event.stopPropagation()
          openContextMenu(event, true)
        }
      }}
      onClickCapture={(event) => {
        suppressOpeningPointerEvent(event)
      }}
    >
      <WorktreeContextMenuPortalScope.Provider value={portalScope}>
        {children}
      </WorktreeContextMenuPortalScope.Provider>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpenState} modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            aria-hidden
            tabIndex={-1}
            className="pointer-events-none absolute size-px opacity-0"
            style={{ left: menuPoint.x, top: menuPoint.y }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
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
                moving ||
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
            <CloudWorkspaceMenuItems
              worktreeId={worktree.id}
              hostId={getWorktreeExecutionHostId(worktree, repo ?? undefined)}
              // Next to Restart / Archive, not after the cloud group.
              moveItem={<WorktreeCloudTransferMenuItem worktreeId={worktree.id} />}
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
              {/* Cloud rows end with Delete, alone (its own danger group); local rows keep it here. */}
              {isCloud ? null : <WorktreeContextMenuDeleteItems model={model} />}
              <DropdownMenuSeparator />
            </>
          )}
          {!isMultiContext && (
            <>
              <DropdownMenuItem onSelect={handleRename} disabled={isDeleting}>
                <Pencil className="size-3.5" />
                {t('auto.components.sidebar.WorktreeContextMenu.editDetails', 'Edit Details…')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={handleTogglePin} disabled={isDeleting}>
                {worktree.isPinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
                {worktree.isPinned
                  ? t('auto.components.sidebar.WorktreeContextMenu.697d0f6e1b', 'Unpin')
                  : t('auto.components.sidebar.WorktreeContextMenu.3baa7d6507', 'Pin')}
              </DropdownMenuItem>
            </>
          )}
          <WorktreeStatusMenuItems
            contextWorkspaceStatus={contextWorkspaceStatus}
            deletingContext={deletingContext}
            isMultiContext={isMultiContext}
            onAssignWorkspaceStatus={handleAssignWorkspaceStatus}
            workspaceStatuses={workspaceStatuses}
          />
          {!isMultiContext && (
            <WorktreeHandToBotMenuItem worktree={worktree} disabled={isDeleting} />
          )}
          {!isMultiContext && (
            <>
              <DropdownMenuSeparator />
              {cloudActions && !cloudActions.offers('openIn') ? null : (
                <WorktreeOpenInAndSshSubMenus
                  worktree={worktree}
                  connectionId={repo?.connectionId ?? null}
                  disabled={isDeleting}
                />
              )}
              <WorktreeCopySubMenu model={model} cloudActions={cloudActions} />
              {/* Nesting and project groups are this computer's arrangement; not for cloud. */}
              {isCloud ? null : <WorktreeLineageSubMenu model={model} />}
              {isCloud ? null : <WorktreeProjectGroupSubMenu model={model} />}
              {folderWorkspaceId ? (
                <WslMoveFolderWorkspaceMenuItem folderWorkspaceId={folderWorkspaceId} />
              ) : null}
              <WslMovedWorkspaceUseHereMenuItem worktree={worktree} />
            </>
          )}
          {isMultiContext && hasAnyContextLineage ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={handleRemoveParentLink} disabled={deletingContext}>
                <Unlink className="size-3.5" />
                {t('auto.components.sidebar.WorktreeContextMenu.579b1a8e61', 'Remove from Parent')}
              </DropdownMenuItem>
            </>
          ) : null}
          {shouldRevealWorktreeDeveloperMenu({ developerMenuRevealed, isMultiContext }) ? (
            <>
              <DropdownMenuSeparator />
              <WorktreeDeveloperMenu worktreeId={worktree.id} disabled={isDeleting} />
            </>
          ) : null}
          {isCloud && !openedFromAgentRow ? (
            <>
              <DropdownMenuSeparator />
              <WorktreeContextMenuDeleteItems model={model} />
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <WorktreeContextMenuOverlays model={model} />
    </div>
  )
}
