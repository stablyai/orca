import { Suspense, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import {
  isHostIdleStoppedText,
  isPaneOwnerRecoveryError,
  isWslLoginCheckTimeout
} from '../errors/terminal-error-display'
import { useRetrySilentServicePanes } from '../errors/use-retry-silent-service-panes'
import { requestTerminalPaneRecovery } from '../render-health/recovery/terminal-pane-recovery'
import { useStartRetryOffered } from '../render-health/recovery/manual-recovery-offer'
import { openTerminalBesideTab } from '../context-menu/open-terminal-beside-tab'
import { canPeekTerminalFileTarget } from '../links/file-peek/terminal-file-peek-target'
import type { TerminalPaneGroups } from './terminal-pane-groups'
import { focusPanePreservingOverlays } from '@/lib/pane-manager/pane-focus/pane-overlay-focus'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { useWorkspaceRuntimeEnvironmentId } from '@/lib/workspace/ownership/workspace-runtime-environment'
import {
  selectWslHostAwaitingUserConnect,
  wslHostConnectKeys
} from '@/runtime/hosts/wsl/wsl-host-awaiting-user-connect'
import { startWslHostAndReloadProjects } from '@/runtime/hosts/wsl/wsl-host-user-start'
import { useErrorBesideWslBridgeOfflineStrip } from '@/components/wsl-move/distro-offline/wsl-bridge-offline-strip-shown'
import { paneHostConnectTarget } from './pane-host-connect-target'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { RUNTIME_IDLE_STOPPED_MESSAGE } from '#shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'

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
const TerminalLinkFilePreview = lazy(() =>
  import('../links/file-peek/TerminalLinkFilePreview').then((module) => ({
    default: module.TerminalLinkFilePreview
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
  tabSurface,
  paneHost,
  linkAction,
  search,
  dialogs,
  errors,
  daemonActions,
  ptyCallbacks,
  quickCommands,
  startupActions,
  closeActions,
  mount,
  activeView,
  paneOnClient,
  errorReplacedByStartCard,
  hasOpenedSearch
}: Pick<
  TerminalPaneGroups,
  | 'tabSurface'
  | 'paneHost'
  | 'linkAction'
  | 'search'
  | 'dialogs'
  | 'errors'
  | 'daemonActions'
  | 'ptyCallbacks'
  | 'quickCommands'
  | 'startupActions'
  | 'closeActions'
  | 'mount'
  | 'activeView'
> & {
  paneOnClient: boolean
  errorReplacedByStartCard: boolean
  hasOpenedSearch: boolean
}): React.JSX.Element {
  const { isActive, tabId } = tabSurface
  const { paneTransportsRef } = paneHost
  const { closeTerminalLinkActions, terminalLinkActionRequest } = linkAction
  const filePreviewEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.terminalLinkMenuFilePreview !== false
  )
  const linkedFile = terminalLinkActionRequest?.filePreviewTarget
  // Why the request, not its file: xterm reuses the link, and each click should try again.
  const [requestWithoutPreview, setRequestWithoutPreview] =
    useState<typeof terminalLinkActionRequest>(null)
  const filePreviewTarget =
    filePreviewEnabled &&
    linkedFile &&
    terminalLinkActionRequest !== requestWithoutPreview &&
    canPeekTerminalFileTarget(linkedFile)
      ? linkedFile
      : null
  const { searchInputRef, searchOpen, searchStateRef, setSearchOpen } = search
  const {
    agentSessionContinuation,
    agentSessionFork,
    quickCommandDraft,
    quickCommandEditorHostId,
    quickCommandEditorOpen,
    setAgentSessionContinuation,
    setAgentSessionFork,
    setQuickCommandEditorOpen
  } = dialogs
  const { sessionStateSaveFailureMessage, setSessionStateSaveFailureMessage } = errors
  const { dismissTerminalError, onPtyErrorClearedRef } = ptyCallbacks
  useRetrySilentServicePanes({
    paneTransportsRef,
    terminalErrorsByPaneId: errors.terminalErrorsByPaneId
  })
  const { saveQuickCommand } = quickCommands
  const { openDiskSpaceAnalyzer } = startupActions
  const { handleRequestClosePane } = closeActions
  const { terminalManager } = mount
  const { activeAgentId, activePane, showSshReconnectOverlay, visibleTerminalError } = activeView
  // WSL hosts off and this host not connected yet: the pane's error is a wait on the user's Connect.
  const ownerEnvironmentId = useWorkspaceRuntimeEnvironmentId(tabSurface.worktreeId)
  const awaitingConnect = useAppStoreFieldsWhen(
    ownerEnvironmentId !== null,
    wslHostConnectKeys,
    (state) => selectWslHostAwaitingUserConnect(state, ownerEnvironmentId),
    false
  )
  const errorWorktreeId = visibleTerminalError ? tabSurface.worktreeId : null
  const wslBridgeDistro = useAppStoreFieldsWhen(
    Boolean(errorWorktreeId),
    ['activeWorktreeId', 'activeWorkspaceExecutionHostId', 'repos', 'worktreesByRepo'],
    (state) => {
      const worktree = errorWorktreeId ? findWorktreeById(state, errorWorktreeId) : null
      return worktree ? (parseWslUncPath(worktree.path)?.distro ?? null) : null
    },
    null
  )
  const paneError = useErrorBesideWslBridgeOfflineStrip(
    tabSurface.worktreeId,
    visibleTerminalError?.error ?? null
  )
  const hostStoppedIdle = isHostIdleStoppedText(paneError ?? '')
  // Why an effect: the pane's server lives on its transport, a ref render can't read.
  const [connectTarget, setConnectTarget] = useState<string | null>(null)
  const activePaneId = activePane?.id
  useEffect(() => {
    setConnectTarget(
      paneHostConnectTarget({
        awaitingConnect,
        hostStoppedIdle,
        ownerEnvironmentId,
        transport:
          activePaneId === undefined ? undefined : paneTransportsRef.current.get(activePaneId)
      })
    )
  }, [
    awaitingConnect,
    hostStoppedIdle,
    ownerEnvironmentId,
    activePaneId,
    visibleTerminalError,
    paneTransportsRef
  ])
  // Its remount rebuilds every split, and a tab in chat view refuses one.
  const offersStartRetry =
    useStartRetryOffered(tabId) &&
    paneHost.paneCount === 1 &&
    !activeView.showsChat &&
    isWslLoginCheckTimeout(visibleTerminalError?.error ?? '')
  const connectHost =
    connectTarget !== null
      ? async (): Promise<boolean> => {
          if (hostStoppedIdle) {
            activePane?.terminal.focus()
            const started = await startWslHostAndReloadProjects(connectTarget)
            if (started) {
              // A pane waiting to start goes on by itself; only one refused as it attached needs this.
              for (const [paneId, transport] of paneTransportsRef.current) {
                if (transport.reopenAfterHostReturned?.(RUNTIME_IDLE_STOPPED_MESSAGE)) {
                  transport.notifyErrorSurfaceDismissed?.(RUNTIME_IDLE_STOPPED_MESSAGE)
                  onPtyErrorClearedRef.current(paneId, RUNTIME_IDLE_STOPPED_MESSAGE)
                }
              }
            }
            return started
          }
          // A connected host's panes retry by themselves (useRetryPanesWhenWslHostReturns).
          const connected = await startWslHostAndReloadProjects(connectTarget)
          if (connected) {
            dismissTerminalError()
          }
          return connected
        }
      : undefined

  return (
    <>
      {/* Let SSH recovery and a stopped WSL distro's Start own the pane instead of the raw error toast. */}
      {visibleTerminalError &&
      paneError !== null &&
      isActive &&
      !showSshReconnectOverlay &&
      !errorReplacedByStartCard &&
      !visibleTerminalError.accountRefusal &&
      activePane
        ? createPortal(
            <Suspense fallback={null}>
              <TerminalErrorToast
                error={paneError}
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
                          Promise.resolve(transport?.retryRecovery?.(true) ?? false)
                        )
                      }
                    : offersStartRetry
                      ? () =>
                          requestTerminalPaneRecovery({
                            tabId,
                            ptyId: null,
                            reason: 'spawn-left-pane-unbound',
                            trigger: 'user'
                          })
                      : undefined
                }
                onOpenNewTerminal={() => void openTerminalBesideTab(tabId)}
                onClosePane={() => handleRequestClosePane(activePane.id)}
                onConnectHost={connectHost}
                wslBridgeDistro={wslBridgeDistro}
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
      {(searchOpen || hasOpenedSearch) && (
        <Suspense fallback={null}>
          <TerminalSearch
            container={activePane?.container ?? null}
            isOpen={searchOpen}
            onClose={() => {
              // Before the bar unmounts its focused control, which would drop focus on <body>.
              if (activePane) {
                focusPanePreservingOverlays(activePane)
              }
              setSearchOpen(false)
            }}
            searchAddon={
              searchOpen
                ? (activePane?.searchAddon ?? null)
                : (activePane?.getLoadedSearchAddon?.() ?? null)
            }
            searchStateRef={searchStateRef}
            inputRef={searchInputRef}
          />
        </Suspense>
      )}
      {terminalManager && terminalLinkActionRequest && (
        <Suspense fallback={null}>
          <LinkActionPopover
            request={terminalLinkActionRequest}
            onClose={(dismissed) =>
              closeTerminalLinkActions(dismissed ? terminalLinkActionRequest : undefined)
            }
            preview={
              filePreviewTarget && (
                <Suspense fallback={null}>
                  <TerminalLinkFilePreview
                    target={filePreviewTarget}
                    onNoPreview={() => setRequestWithoutPreview(terminalLinkActionRequest)}
                  />
                </Suspense>
              )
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
