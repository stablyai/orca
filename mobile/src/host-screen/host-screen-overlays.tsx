import { useCallback, useState } from 'react'
import { openExternalLink } from '../platform/external-links/external-link'
import { workspaceRouteHref } from '../navigation/workspace-execution-host'
import { useWorkspaceServer } from '../worktree/execution-hosts/workspace-server'
import { ActionSheetContent } from '../components/sheets/ActionSheetModal'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { BottomDrawerModalHost } from '../components/bottom-drawer/bottom-drawer-modal-host'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { OrcaHookTrustDrawer } from '../components/hook-trust/OrcaHookTrustDrawer'
import { NewWorktreeModalController } from '../new-workspace/creation/modal/NewWorktreeModalController'
import {
  hostNewWorktreeSessionRoute,
  startedThreadSessionRoute
} from '../host-new-worktree-session-route'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { WorkspaceOptionsSheet } from './workspace-options/workspace-options-sheet'
import { HostNewBotSheet } from './host-new-bot-sheet'
import { WorkspaceDetailsSheet } from './workspace-actions/workspace-details-sheet'
import { WorkspaceRenameSheet } from './workspace-actions/workspace-rename-sheet'
import { WorkspaceStatusSheet } from './workspace-actions/workspace-status-sheet'
import { WorkspaceDeleteFailureSheet } from './workspace-actions/workspace-delete-failure-sheet'
import { WorkspaceDeleteConfirmSheet } from './workspace-actions/workspace-delete-confirm-sheet'
import { ProjectRemoveConfirmSheet } from './workspace-actions/project-remove-confirm-sheet'
import { useWorkspaceRowMenuActions } from './workspace-actions/use-workspace-row-menu-actions'
import { useWorkspaceHandToBot } from './workspace-actions/use-workspace-hand-to-bot'
import { useSheetTurn } from '../components/bottom-drawer/use-sheet-turn'
import { useBottomDrawerFollowUp } from '../components/bottom-drawer/use-bottom-drawer-follow-up'
import type { HostScreenController } from './use-host-screen-controller'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { MobileRepoIcon } from '../components/icons/MobileRepoIcon'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useRepoLookById } from './catalog/host-repo-looks'
import { HostUpdateToast } from '../host-update-notice/HostUpdateNotice'
import { isRemoteExecutionHostId } from '../../../src/shared/execution-host/execution-host'

// The sheet's one muted line: the project, then the branch when the name doesn't already say it.
function workspaceSubjectLine(row: Worktree, computer: string | undefined): string {
  const branch = row.branch.replace(/^refs\/heads\//, '')
  const name = row.displayName || row.repo
  return [computer, row.repo, branch && branch !== name ? branch : null].filter(Boolean).join(' · ')
}

export function HostScreenOverlays({
  controller,
  bottomBarHeight,
  computer,
  failureComputer,
  confirmOnly = false
}: {
  controller: HostScreenController
  bottomBarHeight: number
  /** Named by a list that mixes computers. */
  computer?: string
  failureComputer?: string
  /** The confirm opened by itself, so Cancel has no menu to go back to. */
  confirmOnly?: boolean
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  // A workspace on a server the computer reaches: its refusal names that server.
  const { dismissDeleteFailure, hostUpdateFailure } = controller.actions
  const deleteHostId = hostUpdateFailure?.item.hostId
  // Stable: the notice counts its seconds from it.
  const dismissHostUpdate = useCallback(
    () => hostUpdateFailure && dismissDeleteFailure(hostUpdateFailure),
    [dismissDeleteFailure, hostUpdateFailure]
  )
  const deleteServerName =
    deleteHostId && isRemoteExecutionHostId(deleteHostId)
      ? controller.state.hostLabelById.get(deleteHostId)
      : undefined
  const { actions, catalog, client, connState, hostCapabilities, hostDisplay, hostId, state } =
    controller
  const actionTarget = state.actionTarget
  const busy = actionTarget !== null || (!controller.hidden && actions.archiveTrustRequest !== null)
  // Only a failure waits, so it never rises over the confirm's Delete.
  const failure = useSheetTurn(controller.hidden ? null : actions.deleteFailure, busy)
  const repoLookById = useRepoLookById(controller.sectionsResult.repoById)
  // Tied to the menu's row, so a menu closed elsewhere never reopens on the rename sheet.
  const [renameTarget, setRenameTarget] = useState<Worktree | null>(null)
  const [renameUnsaved, setRenameUnsaved] = useState(false)
  const [statusTarget, setStatusTarget] = useState<Worktree | null>(null)
  const [removeProjectTarget, setRemoveProjectTarget] = useState<Worktree | null>(null)
  // Hand off's two choices, swapped into the drawer when both are offered.
  const [handOffChoices, setHandOffChoices] = useState<ActionSheetAction[] | null>(null)
  if (actionTarget === null) {
    if (renameTarget !== null) {
      setRenameTarget(null)
    }
    if (statusTarget !== null) {
      setStatusTarget(null)
    }
    if (removeProjectTarget !== null) {
      setRemoveProjectTarget(null)
    }
    if (handOffChoices !== null) {
      setHandOffChoices(null)
    }
  }
  const handToBot = useWorkspaceHandToBot({
    controller,
    closeMenuThen: (then) => menuFollowUp.closeThen(then)
  })
  const closeActionSheet = () => {
    setRenameTarget(null)
    setStatusTarget(null)
    setRemoveProjectTarget(null)
    setHandOffChoices(null)
    handToBot.reset()
    state.setConfirmDelete(null)
    state.setActionTarget(null)
  }
  const menuFollowUp = useBottomDrawerFollowUp(closeActionSheet)
  // A server row's screens are offered by what that server supports, not the desktop.
  const actionServer = useWorkspaceServer({
    client,
    connState,
    desktopCapabilities: hostCapabilities,
    executionHost: actionTarget?.hostId
  })
  const rowMenuActions = useWorkspaceRowMenuActions({
    controller,
    row: actionTarget,
    server: actionServer,
    onRename: setRenameTarget,
    onMoveToStatus: setStatusTarget,
    onRemoveProject: setRemoveProjectTarget,
    onHandToBot: handToBot.open,
    onChooseHandOff: setHandOffChoices
  })
  const repoLook = actionTarget ? repoLookById.get(actionTarget.repoId) : undefined

  return (
    <>
      <WorkspaceOptionsSheet controller={controller} />
      <HostNewBotSheet controller={controller} />
      {handToBot.newBotSheet}

      {/* iOS cannot present over a closing sibling Modal; delete's confirm, trust prompt and failure share one. */}
      <BottomDrawerModalHost>
        <BottomDrawer
          visible={actionTarget != null}
          dismissible={
            !renameUnsaved &&
            !handToBot.hasGoal &&
            !(handToBot.busy && actionTarget != null && handToBot.target === actionTarget)
          }
          {...menuFollowUp.drawerProps}
        >
          {state.confirmDelete ? (
            <WorkspaceDeleteConfirmSheet
              row={state.confirmDelete}
              hostId={hostId ?? ''}
              rowClient={
                actionServer.routeHost === undefined
                  ? client
                  : (actionServer.server?.client ?? null)
              }
              routeHost={actionServer.routeHost ?? undefined}
              computer={computer}
              onCancel={confirmOnly ? closeActionSheet : () => state.setConfirmDelete(null)}
              onDelete={(force) => {
                if (state.confirmDelete) {
                  void actions.handleDeleteWorktree(state.confirmDelete, force)
                }
                state.setConfirmDelete(null)
                state.setActionTarget(null)
              }}
            />
          ) : actionTarget && renameTarget === actionTarget ? (
            <WorkspaceRenameSheet
              hostId={hostId ?? ''}
              hostName={hostDisplay.title}
              row={actionTarget}
              rename={actions.renameWorktree}
              blockedOffline={actions.workspaceRenameWrite.blockedOffline}
              onClose={closeActionSheet}
              onUnsavedChange={setRenameUnsaved}
            />
          ) : actionTarget && removeProjectTarget === actionTarget ? (
            <ProjectRemoveConfirm
              controller={controller}
              row={actionTarget}
              server={actionServer}
              onCancel={() => setRemoveProjectTarget(null)}
              onDone={closeActionSheet}
            />
          ) : actionTarget && statusTarget === actionTarget ? (
            <WorkspaceStatusSheet
              row={actionTarget}
              statuses={state.view.workspaceStatuses}
              onPick={actions.setWorktreeStatus}
              onClose={closeActionSheet}
            />
          ) : actionTarget && handToBot.target === actionTarget ? (
            handToBot.sheet(actionTarget, closeActionSheet)
          ) : handOffChoices ? (
            <ActionSheetContent
              key="handOff"
              title={t('hostScreen.hostScreenOverlays.handOff', 'Hand off')}
              actions={handOffChoices.map((choice) => ({
                ...choice,
                onPress: () => {
                  setHandOffChoices(null)
                  choice.onPress()
                }
              }))}
            />
          ) : (
            <ActionSheetContent
              actions={rowMenuActions}
              title={actionTarget ? actionTarget.displayName || actionTarget.repo : undefined}
              message={actionTarget ? workspaceSubjectLine(actionTarget, computer) : undefined}
              headerIcon={
                actionTarget ? (
                  <MobileRepoIcon
                    repoIcon={repoLook?.icon ?? null}
                    size={17}
                    color={repoLook?.color ?? colors.textSecondary}
                  />
                ) : undefined
              }
            >
              {actionTarget ? (
                <WorkspaceDetailsSheet
                  row={actionTarget}
                  onOpenLink={(url) => {
                    openExternalLink(url)
                    state.setActionTarget(null)
                  }}
                />
              ) : null}
            </ActionSheetContent>
          )}
        </BottomDrawer>

        <OrcaHookTrustDrawer
          visible={!controller.hidden && actions.archiveTrustRequest != null}
          prompt={actions.archiveTrustRequest?.prompt ?? null}
          busy={actions.archiveTrustRequest?.checking}
          onRunOnce={() => void actions.approveArchiveTrust(false)}
          onAlwaysTrust={() => void actions.approveArchiveTrust(true)}
          onDontRun={actions.skipArchiveHook}
          onClose={actions.cancelArchiveTrust}
          // The close ends after its animation, too late to stop an approval still being checked.
          onDismissChange={(closing) => closing && actions.cancelArchiveTrustCheck()}
        />

        <WorkspaceDeleteFailureSheet
          failure={failure}
          // Delete there overrides one workspace's script, so the path shows which one.
          subjectOf={({ item, script }) =>
            script && item.path
              ? [failureComputer, item.path].filter(Boolean).join(' · ')
              : workspaceSubjectLine({ ...item, branch: item.branch || item.path }, failureComputer)
          }
          onDismiss={actions.dismissDeleteFailure}
          onDeleteAnyway={actions.deleteDespiteArchiveHookFailure}
        />
      </BottomDrawerModalHost>

      <HostUpdateToast
        key={hostUpdateFailure?.id}
        // A sheet would cover it for all of its five seconds.
        visible={!controller.hidden && !!hostUpdateFailure && !busy && !actions.deleteFailure}
        {...(deleteServerName ? { serverName: deleteServerName } : {})}
        onDismiss={dismissHostUpdate}
        bottomInset={bottomBarHeight}
        {...(hostId ? { hostId } : {})}
      />

      <ConfirmModal
        visible={state.confirmRemoveHost}
        title={t('hostScreen.hostScreenOverlays.removeHost', 'Remove Host')}
        message={t(
          'hostScreen.hostScreenOverlays.removeHostMessage',
          'Remove "{{name}}"? You can re-pair later.',
          { name: state.hostName }
        )}
        confirmLabel={t('common.remove', 'Remove')}
        destructive
        onConfirm={() => void actions.handleRemoveHost()}
        onCancel={() => state.setConfirmRemoveHost(false)}
      />

      <NewWorktreeModalController
        visible={state.showNewWorktree}
        closesOnSend
        client={client}
        hostCapabilities={hostCapabilities}
        hostId={hostId}
        hostLabelById={state.hostLabelById}
        existingWorktrees={catalog.launcherWorktrees}
        existingWorktreesLoading={catalog.launcherWorktreesLoading}
        // Use the platform opener: React Native Linking.openURL resolves without opening anything inside the shell’s WebView.
        openExternalUrl={openExternalLink}
        onCreated={(worktreeId, worktreeName, warning, executionHost) => {
          void catalog.fetchWorktrees({ allowDuringModal: true })
          actions.navigateFromHostList(
            workspaceRouteHref(
              hostNewWorktreeSessionRoute(hostId, worktreeId, worktreeName, warning),
              executionHost
            )
          )
        }}
        onThreadStarted={(thread, executionHost) =>
          actions.navigateFromHostList(
            workspaceRouteHref(startedThreadSessionRoute(hostId, thread), executionHost),
            thread.paneKey !== undefined
          )
        }
        onClose={actions.closeNewWorktreeModal}
      />
    </>
  )
}

function ProjectRemoveConfirm({
  controller,
  row,
  server,
  onCancel,
  onDone
}: {
  controller: HostScreenController
  row: Worktree
  server: ReturnType<typeof useWorkspaceServer>
  onCancel: () => void
  onDone: () => void
}) {
  const t = useMobileTranslation()
  const desktopName = controller.hostDisplay.title
  // A server row's project lives on that server, so the confirm names it rather than the computer.
  const hostName = server.server?.name ?? desktopName
  return (
    <ProjectRemoveConfirmSheet
      projectName={row.repo}
      hostName={hostName}
      waiting={controller.hostStatusPending || server.server?.gates.statusPending === true}
      onCancel={onCancel}
      onRemove={() => {
        void controller.actions.removeProject(
          row,
          { hostName, desktopName, serverGates: server.server?.gates ?? null },
          t
        )
        onDone()
      }}
    />
  )
}
