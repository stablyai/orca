import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Bell, BellOff, Pencil, Pin, PinOff, Unlink } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { WorktreeDeveloperMenu } from '../open/WorktreeDeveloperMenu'
import { WorkspaceSleepMenuItems } from '../sleep/WorkspaceSleepMenuItems'
import { WorkspaceVmLifecycleMenuItems } from '../sleep/WorkspaceVmLifecycleMenuItems'
import { usePairedSleepRefusalHint } from '../sleep/use-paired-sleep-refusal'
import { CloudWorkspaceMenuItems } from '@/components/orca-cloud/CloudWorkspaceMenuItems'
import { useCloudWorkspace } from '@/lib/orca-cloud/orca-cloud-workspace-store'
import { useIsCloudHostRow } from '@/lib/orca-cloud/cloud-host-rows'
import { getWorktreeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { WorktreeOpenInAndSshSubMenus } from '../cloud-ssh/WorktreeOpenInAndSshSubMenus'
import { WorktreeCloudTransferMenuItem } from './WorktreeCloudTransferMenuItem'
import { useCloudWorkspaceActions } from '@/components/orca-cloud/use-cloud-workspace-actions'
import { useTranslate } from '@/i18n/use-translate'
import type { WorktreeContextMenuModel } from './use-worktree-context-menu-model'
import { WorktreeStatusMenuItems } from '../../workspace-status/presentation/WorktreeStatusMenuItems'
import { WorktreeWslHostStartMenuItem } from '../../workspace-card/host/WorktreeWslHostStartMenuItem'
import { WorktreeContextMenuOverlays } from './WorktreeContextMenuOverlays'
import { WorktreeNotificationMuteMenuItem } from './WorktreeNotificationMuteMenuItem'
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
  agentRow,
  openedFromKeyboard
}: {
  model: WorktreeContextMenuModel
  openedFromAgentRow: boolean
  agentRow: AgentRowMenuTarget | null
  openedFromKeyboard: boolean
}): React.JSX.Element {
  const {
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
    setMenuOpenState,
    sleepLabel,
    sleepableWorktrees,
    subtreeSleepableWorktrees,
    suppressOpeningPointerEvent,
    worktree,
    workspaceStatuses
  } = model
  const t = useTranslate()
  // Paired rows too: a workspace opened here but created elsewhere is still cloud.
  const isCloud = useIsCloudHostRow(worktree)
  // LIFECYCLE-MATRIX: what this cloud workspace offers in its state (null off Orca Cloud).
  const cloudActions = useCloudWorkspaceActions(worktree.id)
  const sleepRefusedHint = usePairedSleepRefusalHint(worktree.id)
  // "Move to this computer" is capturing this cloud workspace: Sleep waits until it ends.
  const moving = useCloudWorkspace((s) => s.pending[worktree.id] === 'move')
  useWorktreeContextMenuDeleteShortcut({
    enabled:
      menuOpen &&
      !openedFromAgentRow &&
      !contextDeletePending &&
      shouldShowWorktreeContextMenuDeleteShortcut({
        isMultiContext,
        worktree,
        batchDeleteCount: batchDeleteWorktrees.length
      }),
    onDelete: handleDelete
  })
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

  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpenState} modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            aria-hidden
            tabIndex={-1}
            className="pointer-events-none absolute size-px opacity-0"
            style={{ left: menuPoint.x, top: menuPoint.y }}
          />
        </DropdownMenuTrigger>
        <AgentRowAwareMenuContent
          agentRow={agentRow}
          worktreeId={worktree.id}
          openedFromKeyboard={openedFromKeyboard}
          onClose={() => setMenuOpenState(false)}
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
        </AgentRowAwareMenuContent>
      </DropdownMenu>
      <WorktreeContextMenuOverlays model={model} />
    </>
  )
}
