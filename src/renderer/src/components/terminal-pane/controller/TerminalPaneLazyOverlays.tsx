import { Suspense, useEffect, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { createPortal } from 'react-dom'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { isPaneOwnerRecoveryError } from '../errors/terminal-error-display'
import { openTerminalBesideTab } from '../context-menu/open-terminal-beside-tab'
import {
  getMovedFolderTargetForTerminal,
  MOVED_FOLDER_TERMINAL_FIELDS
} from '../errors/terminal-error-moved-folder'
import type { TerminalPaneController } from './use-terminal-pane-controller'
import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useWorkspaceRuntimeEnvironmentId } from '@/lib/workspace/ownership/workspace-runtime-environment'
import { selectWslHostAwaitingUserConnect } from '@/runtime/hosts/wsl/wsl-host-awaiting-user-connect'
import { startWslHostAndReloadProjects } from '@/runtime/hosts/wsl/wsl-host-user-start'
import { paneHostConnectTarget } from './pane-host-connect-target'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { parseWslUncPath } from '../../../../../shared/file-access/wsl-paths'

const TerminalSearch = lazy(() => import('@/components/terminal-pane/search/TerminalSearch'))
const AgentSessionContinuationDialog = lazy(() =>
  import('@/components/agent-session-continuation/AgentSessionContinuationDialog').then(
    (module) => ({ default: module.AgentSessionContinuationDialog })
  )
)
const TerminalErrorToast = lazy(() =>
  import('../errors/TerminalErrorToast').then((module) => ({
    default: module.TerminalErrorToast
  }))
)
const TerminalSessionStateSaveFailureDialog = lazy(() =>
  import('../layout/persistence/TerminalSessionStateSaveFailureDialog').then((module) => ({
    default: module.TerminalSessionStateSaveFailureDialog
  }))
)
const LinkActionPopover = lazy(() =>
  import('@/components/link-actions/LinkActionPopover').then((module) => ({
    default: module.LinkActionPopover
  }))
)
const TerminalAgentSessionForkDialog = lazy(() =>
  import('../session-fork/TerminalAgentSessionForkDialog').then((module) => ({
    default: module.TerminalAgentSessionForkDialog
  }))
)
const TerminalQuickCommandEditorDialog = lazy(() =>
  import('../quick-commands/TerminalQuickCommandEditorDialog').then((module) => ({
    default: module.TerminalQuickCommandEditorDialog
  }))
)

export function TerminalPaneLazyOverlays({
  controller,
  paneOnClient,
  errorReplacedByStartCard,
  hasOpenedSearch
}: {
  controller: TerminalPaneController
  paneOnClient: boolean
  errorReplacedByStartCard: boolean
  hasOpenedSearch: boolean
}): React.JSX.Element {
  const {
    activeAgentId,
    activePane,
    agentSessionContinuation,
    agentSessionFork,
    closeTerminalLinkActions,
    daemonActions,
    dismissTerminalError,
    handleRequestClosePane,
    isActive,
    openDiskSpaceAnalyzer,
    panePtyBindingsRef,
    paneTransportsRef,
    quickCommandDraft,
    quickCommandEditorHostId,
    quickCommandEditorOpen,
    saveQuickCommand,
    searchInputRef,
    searchOpen,
    searchStateRef,
    sessionStateSaveFailureMessage,
    setAgentSessionContinuation,
    setAgentSessionFork,
    setQuickCommandEditorOpen,
    setSearchOpen,
    setSessionStateSaveFailureMessage,
    showSshReconnectOverlay,
    tabId,
    terminalLinkActionRequest,
    terminalManager,
    visibleTerminalError
  } = controller
  // WSL hosts off and this host not connected yet: the pane's error is a wait on the user's Connect.
  const ownerEnvironmentId = useWorkspaceRuntimeEnvironmentId(controller.worktreeId)
  const awaitingConnect = useAppStore((s) =>
    selectWslHostAwaitingUserConnect(s, ownerEnvironmentId)
  )
  // Read only while an error shows: a share project's missing distro gets its own next steps.
  const wslBridgeDistro = useAppStore((s) => {
    const worktree =
      visibleTerminalError && controller.worktreeId
        ? findWorktreeById(s, controller.worktreeId)
        : null
    return worktree ? (parseWslUncPath(worktree.path)?.distro ?? null) : null
  })
  // Why an effect: the pane's server lives on its transport, a ref render can't read.
  const [connectTarget, setConnectTarget] = useState<string | null>(null)
  const activePaneId = activePane?.id
  useEffect(() => {
    setConnectTarget(
      paneHostConnectTarget({
        awaitingConnect,
        ownerEnvironmentId,
        transport:
          activePaneId === undefined ? undefined : paneTransportsRef.current.get(activePaneId)
      })
    )
  }, [awaitingConnect, ownerEnvironmentId, activePaneId, visibleTerminalError, paneTransportsRef])
  const connectHost =
    connectTarget !== null
      ? async (): Promise<boolean> => {
          // A connected host's panes retry by themselves (useRetryPanesWhenWslHostReturns).
          const connected = await startWslHostAndReloadProjects(connectTarget)
          if (connected) {
            dismissTerminalError()
          }
          return connected
        }
      : undefined
  const movedFolder = useAppStoreFields(
    MOVED_FOLDER_TERMINAL_FIELDS,
    useShallow((state) =>
      visibleTerminalError && activePane
        ? getMovedFolderTargetForTerminal(
            state,
            panePtyBindingsRef.current.get(activePane.id)?.getOwnerContext()
          )
        : null
    )
  )

  return (
    <>
      {/* Let SSH recovery and a stopped WSL distro's Start own the pane instead of the raw error toast. */}
      {visibleTerminalError &&
      isActive &&
      !showSshReconnectOverlay &&
      !errorReplacedByStartCard &&
      activePane
        ? createPortal(
            <Suspense fallback={null}>
              <TerminalErrorToast
                error={visibleTerminalError.error}
                sshReconnectOwned={visibleTerminalError.sshReconnectOwned}
                agentId={activeAgentId}
                paneOnClient={paneOnClient}
                onDismiss={dismissTerminalError}
                onRestartDaemon={() => daemonActions.setPending('restart')}
                onRestoreTerminalFocus={() => activePane.terminal.focus()}
                onRetry={
                  isPaneOwnerRecoveryError(visibleTerminalError.error)
                    ? () => {
                        const transport = paneTransportsRef.current.get(activePane.id)
                        // Why the held pane's own retry: the card keeps "Retrying…" until it is known.
                        return (
                          transport?.retryPaneOwner?.() ??
                          Promise.resolve(transport?.retryRecovery?.() ?? false)
                        )
                      }
                    : undefined
                }
                onOpenNewTerminal={() => void openTerminalBesideTab(tabId)}
                onClosePane={() => handleRequestClosePane(activePane.id)}
                onConnectHost={connectHost}
                wslBridgeDistro={wslBridgeDistro}
                movedFolder={movedFolder}
                onFolderLocated={dismissTerminalError}
              />
            </Suspense>,
            activePane.container,
            `terminal-error-${activePane.id}`
          )
        : null}
      {isActive && sessionStateSaveFailureMessage !== null && (
        <Suspense fallback={null}>
          <TerminalSessionStateSaveFailureDialog
            open
            failureMessage={sessionStateSaveFailureMessage}
            onDismiss={() => setSessionStateSaveFailureMessage(null)}
            onOpenSpaceAnalyzer={openDiskSpaceAnalyzer}
          />
        </Suspense>
      )}
      {activePane?.container &&
        (searchOpen || hasOpenedSearch) &&
        createPortal(
          <Suspense fallback={null}>
            <TerminalSearch
              isOpen={searchOpen}
              onClose={() => setSearchOpen(false)}
              searchAddon={
                searchOpen
                  ? (activePane.searchAddon ?? null)
                  : (activePane.getLoadedSearchAddon?.() ?? null)
              }
              searchStateRef={searchStateRef}
              inputRef={searchInputRef}
            />
          </Suspense>,
          activePane.container
        )}
      {terminalManager && terminalLinkActionRequest && (
        <Suspense fallback={null}>
          <LinkActionPopover
            request={terminalLinkActionRequest}
            onClose={(dismissed) =>
              closeTerminalLinkActions(dismissed ? terminalLinkActionRequest : undefined)
            }
          />
        </Suspense>
      )}
      {quickCommandEditorOpen && (
        <Suspense fallback={null}>
          <TerminalQuickCommandEditorDialog
            command={quickCommandDraft}
            hostId={quickCommandEditorHostId}
            onOpenChange={setQuickCommandEditorOpen}
            onSave={saveQuickCommand}
          />
        </Suspense>
      )}
      {agentSessionFork && (
        <Suspense fallback={null}>
          <TerminalAgentSessionForkDialog
            open
            fork={agentSessionFork}
            onOpenChange={(open) => !open && setAgentSessionFork(null)}
          />
        </Suspense>
      )}
      {agentSessionContinuation && (
        <Suspense fallback={null}>
          <AgentSessionContinuationDialog
            open
            request={agentSessionContinuation}
            onOpenChange={(open) => !open && setAgentSessionContinuation(null)}
          />
        </Suspense>
      )}
    </>
  )
}
