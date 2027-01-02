import { useTerminalPaneEndActions } from './use-terminal-pane-end-actions'
import { Fragment, useState, type CSSProperties } from 'react'
import { lazyWithLocalRetry } from '@/app-shell/startup/lazy-with-retry'
import { LazyOverlayBoundary } from '@/components/error-boundaries/LazyOverlayBoundary'
import { TerminalRestoringPlaceholder } from '../mounting/TerminalRestoringPlaceholder'
import { terminalPaneMenuAgentIdProps } from '../context-menu/terminal-pane-menu-agent-session-actions'
import { TerminalPaneFileDropOwners } from '../input/file-drop/TerminalPaneFileDropOwner'
import { DaemonActionDialog } from '@/components/shared/useDaemonActions'
import { hasWorkspaceFileDragType } from '@/lib/files/drop/workspace-file-drag'
import CloseTerminalDialog from '../layout/close/CloseTerminalDialog'
import TerminalPaneHeaderOverlay from '../titles/TerminalPaneHeaderOverlay'
import { showsPaneHeaders } from '../titles/split-pane-header-mode'
import { AgentLaunchPaneNoticePortal } from '../launch-outcome/AgentLaunchPaneNotice'
import { SessionRestoredBannerPortals } from '../session-restore/SessionRestoredBannerPortals'
import { handleInternalTerminalFileDrop } from '../input/file-drop/terminal-drop-handler'
import { TerminalPaneNativeChatPortal } from '../chat/TerminalPaneNativeChatPortal'
import { TerminalPaneSleepingPortals } from '../session-restore/spawn-deferral/TerminalPaneSleepingPortals'
import { TerminalPaneCodexRestartPortals } from './TerminalPaneCodexRestartPortals'
import { TerminalPaneMobileDriverPortals } from '../mobile-driver/TerminalPaneMobileDriverPortals'
import { TerminalPaneProcessExitPortals } from '../process-exit/TerminalPaneProcessExitPortals'
import { TerminalPaneSshReconnectPortals } from '../pty-transport/recovery/ssh/TerminalPaneSshReconnectPortals'
import { TerminalPaneRecoveryPortals } from '../pty-transport/remote-runtime/recovery/TerminalPaneRecoveryPortals'
import { TerminalUrlHover } from '../links/http/TerminalUrlHover'
import { TerminalLinkTooltip } from '../links/TerminalLinkTooltip'
import { TerminalAccountRefusalPortals } from '../account-refusal/TerminalAccountRefusalPortals'
import { TerminalPaneLazyOverlays } from './TerminalPaneLazyOverlays'
import { TerminalPaneSelectionCommentsPortals } from '../selection-comments/TerminalPaneSelectionCommentsPortals'
import type { TerminalPaneGroups } from './terminal-pane-groups'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { terminalPaneRecoveryController } from './terminal-pane-recovery-controller'
import { useWslHostStartCardReplacesPaneError } from '../pty-transport/recovery/wsl/use-wsl-host-stopped-pane'
import { terminalPaneMenuAddToChat } from '../clipboard/terminal-pane-menu-copy-actions'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'

const TerminalContextMenu = lazyWithLocalRetry(() => import('../context-menu/TerminalContextMenu'))

export function TerminalPaneSurface({ groups }: { groups: TerminalPaneGroups }): React.JSX.Element {
  const paneEndActions = useTerminalPaneEndActions(groups)
  const { cwd, isActive, isVisible, showSplitButton, tabId, worktreeId } = groups.tabSurface
  const { managerRef, paneCount, paneTransportsRef } = groups.paneHost
  const { expandedPaneId } = groups.expansion
  const { searchOpen } = groups.search
  const { pendingCloseConfirmation } = groups.dialogs
  const { paneTitleOverlayRects, paneTitles } = groups.titles
  const {
    handleStartRename,
    renameInputRef,
    renameValue,
    renamingPaneId,
    setContainerRef,
    setRenameValue
  } = groups.rename
  const { isTabPinned } = groups.savedTab
  const { effectiveChatViewMode, handleToggleNativeChat } = groups.chat
  const { keybindings } = groups.config
  const { expectedLayoutLeafIdsAttr } = groups.launch
  const { sessionRestoredBannerPaneIds } = groups.restoredBanner
  const { openQuickCommandEditor, quickCommandRepoId, quickCommandRepoLabel } = groups.quickCommands
  const { handleCancelClose, handleConfirmClose } = groups.closeActions
  const { terminalMountPhase, terminalManager } = groups.mount
  const { handleRemoveTitle, handleRenameBlur, handleRenameCancel, handleRenameSubmit } =
    groups.renameActions
  const {
    contextMenu,
    quickCommandHostLoadFailed,
    quickCommandHostOwnershipPending,
    visibleQuickCommandHosts
  } = groups.paneMenu
  const {
    activatePaneTitleInteraction,
    beginPaneDragFromHeader,
    handlePrimarySelectionAuxClick,
    handlePrimarySelectionMiddleMouseDown,
    splitTerminalPaneFromHeader
  } = groups.paneActions
  const {
    hiddenStartupStyle,
    paneTitleBackground,
    terminalBackground,
    terminalContainerStyle,
    terminalContentVisible,
    titleUsesLightSurface
  } = groups.appearance
  const {
    activeAgentId,
    activePane,
    activePaneRuntimeEnvironmentId,
    managedPanes,
    visibleLaunchRefusal,
    visibleTerminalError
  } = groups.activeView
  const {
    activePaneCanContinueInNewSession,
    activePaneCanResumeInChat,
    activePaneIsChatLeaf,
    chatPane,
    contextMenuCanContinueInNewSession,
    contextMenuCanResumeInChat,
    contextMenuCanToggleChat,
    contextMenuIsChatView,
    handleContextMenuToggleNativeChat,
    handleContextMenuResumeInChat,
    menuAgentIds
  } = groups.chatView
  // Why: an SSH, runtime, or not-yet-known host must not be described with this client's OS/shell.
  const paneOnClient = useAppStoreFieldsWhen(
    Boolean(visibleTerminalError),
    workspaceOwnerKeys,
    (state) => getKnownExecutionHostIdForWorktree(state, worktreeId) === LOCAL_EXECUTION_HOST_ID,
    false
  )
  const errorReplacedByStartCard = useWslHostStartCardReplacesPaneError(
    visibleTerminalError ? worktreeId : null,
    activePaneRuntimeEnvironmentId
  )
  const hasPaneHeader = showsPaneHeaders({ showSplitButton })
  const chatMatchesTerminal = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatAppearance?.matchTerminalInterface === true
  )
  const documentDark = useDocumentDarkTheme()
  const chatPaneHeader =
    effectiveChatViewMode && chatPane
      ? {
          paneId: chatPane.id,
          surface: (chatMatchesTerminal ? titleUsesLightSurface : !documentDark)
            ? ('light' as const)
            : ('dark' as const),
          titleBg: chatMatchesTerminal ? undefined : 'var(--chat-canvas)'
        }
      : null
  // The chat sets its colors below this root, whose top border continues its canvas (native-chat-appearance.css).
  const rootStyle: CSSProperties & Record<`--${string}`, string> = {
    ...terminalContainerStyle,
    '--terminal-chat-canvas': chatMatchesTerminal
      ? (terminalBackground ?? '#000000')
      : 'var(--chat-canvas)'
  }
  const [hasOpenedSearch, setHasOpenedSearch] = useState(searchOpen)
  if (searchOpen && !hasOpenedSearch) {
    setHasOpenedSearch(true)
  }
  const [hasOpenedContextMenu, setHasOpenedContextMenu] = useState(contextMenu.open)
  if (contextMenu.open && !hasOpenedContextMenu) {
    setHasOpenedContextMenu(true)
  }

  return (
    <>
      <div
        ref={setContainerRef}
        className="terminal-pane-root absolute inset-0 min-h-0 min-w-0"
        data-terminal-tab-id={tabId}
        data-terminal-chat-view={effectiveChatViewMode && activePaneIsChatLeaf ? 'true' : undefined}
        data-terminal-chat-pane={effectiveChatViewMode && chatPane ? '' : undefined}
        data-terminal-layout-leaf-ids={expectedLayoutLeafIdsAttr}
        data-pane-headers={hasPaneHeader ? '' : undefined}
        data-pane-title-surface={titleUsesLightSurface ? 'light' : 'dark'}
        inert={!terminalManager}
        style={terminalManager ? rootStyle : { ...rootStyle, visibility: 'hidden' }}
        onContextMenuCapture={contextMenu.onContextMenuCapture}
        onMouseDownCapture={(event) => {
          contextMenu.onMouseDownCapture(event)
          handlePrimarySelectionMiddleMouseDown(event)
        }}
        onAuxClickCapture={handlePrimarySelectionAuxClick}
        onDragOver={(event) => {
          if (hasWorkspaceFileDragType(event.dataTransfer)) {
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
          }
        }}
        onDrop={(event) => {
          if (!hasWorkspaceFileDragType(event.dataTransfer)) {
            return
          }
          event.preventDefault()
          event.stopPropagation()
          const manager = managerRef.current
          if (!manager) {
            return
          }
          void handleInternalTerminalFileDrop({
            manager,
            paneTransports: paneTransportsRef.current,
            worktreeId,
            tabId,
            cwd,
            dataTransfer: event.dataTransfer,
            dropTarget: event.target
          })
        }}
      />
      {terminalMountPhase === 'host' && <TerminalRestoringPlaceholder />}
      <TerminalPaneFileDropOwners
        tabSurface={groups.tabSurface}
        paneHost={groups.paneHost}
        activeView={groups.activeView}
      />
      <TerminalPaneCodexRestartPortals
        tabSurface={groups.tabSurface}
        paneHost={groups.paneHost}
        savedTab={groups.savedTab}
        activeView={groups.activeView}
      />
      <AgentLaunchPaneNoticePortal
        refusal={visibleLaunchRefusal}
        agentId={activeAgentId}
        isActive={isActive}
        pane={activePane}
        tabId={tabId}
      />
      <TerminalPaneProcessExitPortals
        tabSurface={groups.tabSurface}
        paneProcess={groups.paneProcess}
        processExitActions={groups.processExitActions}
        activeView={groups.activeView}
      />
      <TerminalPaneSshReconnectPortals
        tabSurface={groups.tabSurface}
        sshReconnect={groups.sshReconnect}
        activeView={groups.activeView}
      />
      {groups.daemonActions.pending && <DaemonActionDialog api={groups.daemonActions} />}
      {isVisible &&
        !contextMenu.open &&
        !groups.linkAction.terminalLinkActionRequest &&
        managedPanes.map((pane) => (
          <Fragment key={pane.leafId}>
            <TerminalLinkTooltip tooltip={pane.linkTooltip} />
            <TerminalUrlHover
              paneId={pane.id}
              terminal={pane.terminal}
              linkTooltip={pane.linkTooltip}
              worktreeId={worktreeId}
              paneTransportsRef={paneTransportsRef}
            />
          </Fragment>
        ))}
      <TerminalAccountRefusalPortals
        paneHost={groups.paneHost}
        errors={groups.errors}
        appearance={groups.appearance}
        activeView={groups.activeView}
        ptyCallbacks={groups.ptyCallbacks}
      />
      <TerminalPaneLazyOverlays
        tabSurface={groups.tabSurface}
        paneHost={groups.paneHost}
        linkAction={groups.linkAction}
        search={groups.search}
        dialogs={groups.dialogs}
        errors={groups.errors}
        daemonActions={groups.daemonActions}
        ptyCallbacks={groups.ptyCallbacks}
        quickCommands={groups.quickCommands}
        startupActions={groups.startupActions}
        closeActions={groups.closeActions}
        mount={groups.mount}
        activeView={groups.activeView}
        paneOnClient={paneOnClient}
        errorReplacedByStartCard={errorReplacedByStartCard}
        hasOpenedSearch={hasOpenedSearch}
      />
      {/* Pane headers carry the restore notice themselves. */}
      {hasPaneHeader ? null : (
        <SessionRestoredBannerPortals panes={managedPanes} paneIds={sessionRestoredBannerPaneIds} />
      )}
      <TerminalPaneNativeChatPortal
        paneEndActions={paneEndActions}
        tabSurface={groups.tabSurface}
        expansion={groups.expansion}
        chat={groups.chat}
        paneMenu={groups.paneMenu}
        activeView={groups.activeView}
        chatView={groups.chatView}
      />
      {Boolean(terminalManager) && (contextMenu.open || (isActive && hasOpenedContextMenu)) ? (
        <LazyOverlayBoundary
          boundaryId="terminal.context-menu"
          openKey={contextMenu.open}
          onFail={() => contextMenu.setOpen(false)}
        >
          <TerminalContextMenu
            fallback={null}
            open={contextMenu.open}
            onOpenChange={contextMenu.setOpen}
            onRestoreTerminalFocus={contextMenu.onRestoreTerminalFocus}
            menuPoint={contextMenu.point}
            menuOpenedAtRef={contextMenu.menuOpenedAtRef}
            paneActions={
              contextMenu.menuPaneId === null ? undefined : paneEndActions(contextMenu.menuPaneId)
            }
            canEqualizePaneSizes={contextMenu.paneCount > 1 && expandedPaneId === null}
            onCopy={() => void contextMenu.onCopy()}
            addToChat={
              contextMenu.open
                ? terminalPaneMenuAddToChat(contextMenu.menuPane, tabId, worktreeId)
                : null
            }
            onSelectAll={contextMenu.onSelectAll}
            onPaste={() => void contextMenu.onPaste()}
            onSplitRight={contextMenu.onSplitRight}
            onSplitDown={contextMenu.onSplitDown}
            keybindings={keybindings}
            onEqualizePaneSizes={contextMenu.onEqualizePaneSizes}
            onClearScreen={contextMenu.onClearScreen}
            onResetTerminal={contextMenu.onResetTerminal}
            canContinueAgentSessionInNewSession={contextMenuCanContinueInNewSession}
            onContinueAgentSessionInNewSession={contextMenu.onContinueAgentSessionInNewSession}
            onForkAgentSession={() => void contextMenu.onForkAgentSession()}
            canToggleNativeChat={contextMenuCanToggleChat}
            draftPaneKey={contextMenu.menuPane && makePaneKey(tabId, contextMenu.menuPane.leafId)}
            isNativeChatView={contextMenuIsChatView}
            onToggleNativeChat={handleContextMenuToggleNativeChat}
            canResumeInNewNativeChat={contextMenuCanResumeInChat}
            onResumeInNewNativeChat={handleContextMenuResumeInChat}
            onCopyAgentSessionContext={() => void contextMenu.onCopyAgentSessionContext()}
            quickCommandHosts={visibleQuickCommandHosts}
            quickCommandHostLoadFailed={quickCommandHostLoadFailed}
            quickCommandHostOwnershipPending={quickCommandHostOwnershipPending}
            quickCommandRepoLabel={quickCommandRepoLabel}
            onQuickCommand={contextMenu.onQuickCommand}
            onAddQuickCommand={(hostId) =>
              quickCommandRepoId
                ? openQuickCommandEditor({ type: 'repo', repoId: quickCommandRepoId }, hostId)
                : openQuickCommandEditor({ type: 'global' }, hostId)
            }
            onCopyTerminalId={() => void contextMenu.onCopyTerminalId()}
            onCopyPaneId={contextMenu.onCopyPaneId}
            {...terminalPaneMenuAgentIdProps(contextMenu, menuAgentIds)}
          />
        </LazyOverlayBoundary>
      ) : null}
      {(isActive || isVisible) && (
        <TerminalPaneHeaderOverlay
          tabId={tabId}
          worktreeId={worktreeId}
          cwd={cwd ?? ''}
          showAlwaysOnHeaders={isActive && terminalContentVisible}
          showSplitButton={showSplitButton}
          isTabPinned={isTabPinned}
          paneCount={paneCount}
          hasPaneHeader={hasPaneHeader}
          activePaneId={activePane?.id}
          chatPaneHeader={chatPaneHeader}
          panes={managedPanes}
          paneTitles={paneTitles}
          sessionRestoredBannerPaneIds={sessionRestoredBannerPaneIds}
          paneTitleOverlayRects={paneTitleOverlayRects}
          renamingPaneId={renamingPaneId}
          renameValue={renameValue}
          renameInputRef={renameInputRef}
          titleUsesLightSurface={titleUsesLightSurface}
          paneTitleBackground={paneTitleBackground}
          terminalContentVisible={terminalContentVisible}
          hiddenStartupStyle={hiddenStartupStyle}
          managerRef={managerRef}
          paneTransportsRef={paneTransportsRef}
          canShowTerminal={activePaneIsChatLeaf}
          onShowTerminal={handleToggleNativeChat}
          canResumeInNewNativeChat={activePaneCanResumeInChat}
          canContinueAgentSessionInNewSession={activePaneCanContinueInNewSession}
          onContinueAgentSessionInNewSession={(pane) =>
            contextMenu.runForPane(pane.id, contextMenu.onContinueAgentSessionInNewSession)
          }
          onSplitPane={splitTerminalPaneFromHeader}
          onBeginPaneDrag={beginPaneDragFromHeader}
          onActivatePaneTitleInteraction={activatePaneTitleInteraction}
          onPaneTitleContextMenu={contextMenu.onPaneTitleContextMenu}
          onStartRename={handleStartRename}
          onRemoveTitle={handleRemoveTitle}
          paneEndActions={paneEndActions}
          onRenameValueChange={setRenameValue}
          onRenameSubmit={handleRenameSubmit}
          onRenameCancel={handleRenameCancel}
          onRenameBlur={handleRenameBlur}
        />
      )}
      <TerminalPaneRecoveryPortals controller={terminalPaneRecoveryController(groups)} />
      <TerminalPaneSleepingPortals tabSurface={groups.tabSurface} activeView={groups.activeView} />
      <TerminalPaneMobileDriverPortals
        tabSurface={groups.tabSurface}
        paneHost={groups.paneHost}
        search={groups.search}
        chat={groups.chat}
        paneActions={groups.paneActions}
        activeView={groups.activeView}
      />
      <TerminalPaneSelectionCommentsPortals
        tabSurface={groups.tabSurface}
        paneHost={groups.paneHost}
        search={groups.search}
        config={groups.config}
        paneMenu={groups.paneMenu}
        activeView={groups.activeView}
        chatView={groups.chatView}
      />
      <CloseTerminalDialog
        open={pendingCloseConfirmation !== null}
        copyKind={pendingCloseConfirmation?.copyKind}
        onCancel={handleCancelClose}
        onConfirm={handleConfirmClose}
      />
    </>
  )
}
