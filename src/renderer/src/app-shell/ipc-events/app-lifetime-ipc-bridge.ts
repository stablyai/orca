import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import * as overlay from '@/runtime/workspace-layout/server/pure-client-freeze-controller'
import { installBrowserInitializationPresentationLifetime } from '@/runtime/web-session-tabs-sync/tab-projection/browser-initialization-presentation'
import { installAppBrowserClientHostReclaim } from '@/runtime/browser/client-hosting/app-browser-client-host-reclaim'
import { followSharedHostsInRepoCatalog } from '@/store/repos/shared-host-repo-catalog'
import { applySleepingMailWorktrees } from '@/attention/sleeping-mail-worktrees'
import { disconnectBackendRuntimeHosts } from '@/store/slices/runtime-status/create-runtime-status-slice'
import { refreshRuntimeEnvironmentCatalog } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import {
  disconnectJiraImageHosts,
  observeJiraImageHostStatus
} from '@/runtime/jira/runtime-jira-image-cache'
import { observeRuntimeHostStatusForPendingRemovals } from '@/store/repos/pending-runtime-repo-removal-replay'
import type { RuntimeHostStatusSnapshot } from '#shared/remote-runtime/host-status/runtime-host-status'
import { installRemovedWindowTextNotices } from '@/app-shell/window-ownership/removed-window-text-handover'
import { installStageSavesForOtherWindows } from '@/components/right-sidebar/source-control/commit/save-editors-in-other-windows'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { registerWorktreeActivationIpcBridge } from '@/app-shell/ipc-events/workspace-catalog/worktree-activation-ipc-bridge'
import { startWindowOwnershipClientSync } from '@/lib/workspace/ownership/window-ownership-client'
import { applyOwnershipSnapshot } from '@/app-shell/window-ownership/arriving-folds'
import { installWindowOwnershipSelectionSync } from '@/app-shell/window-ownership/window-ownership-selection-sync'
import { registerWindowOwnershipMovedToast } from '@/app-shell/window-ownership/window-ownership-moved-toast'
import { installMainWindowViewRoutingListener } from '@/app-shell/window-ownership/open-app-view-in-main-window'
import { installSetWindowSelectionSync } from '@/app-shell/window-ownership/set-window-selection-sync'
import { installWindowOwnershipCreatedElsewhereToast } from '@/runtime/window-ownership/window-ownership-created-elsewhere-toast'
import {
  installBotOpenRoutingListener,
  installWindowOwnershipAgentLaunchListener,
  installWindowOwnershipNotesSendListener
} from '@/app-shell/window-ownership/window-ownership-routed-listeners'
import { installEditorOpensFromOtherWindows } from '@/store/slices/editor/opening/open-in-window-showing-file'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { emitPeerMailReturnedWindowEvent } from '@/lib/peer-mail-returned-window-event'
import { emitCodexHistorySizeChangedWindowEvent } from '@/lib/provider-accounts/codex-history-size-changed-window-event'
import { emitMcpServersChangedWindowEvent } from '@/lib/mcp-servers-changed-window-event'
import { emitThreadsChangedWindowEvent } from '@/lib/threads-changed-window-event'
import { installBotHostListing } from '@/lib/bot-host-listing'
import { installEndedChatShares } from '@/components/bots/chat-tree/ended-chat-shares'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { installSharedBotHomeCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-home-catalog'
import { installSharedBotNewChatSwap } from '@/runtime/hosts/shared-bot-hosts/shared-bot-new-chat-swap'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { getTabIdsAwaitingHostHydrationRemount } from '@/components/terminal-pane/mounting/parked-terminal-host-hydration'
import { emitAutomationsChangedWindowEvent } from '@/components/automations/events/automations-changed-window-event'
import { emitWorkspaceCleanupRunFinishedWindowEvent } from '@/runtime/workspace-cleanup/workspace-cleanup-run-finished-window-event'
import { createBackgroundSleepingAgentWakeDispatcher } from '@/lib/agent-session/resume/wake-sleeping-agents-in-background'
import { remoteRuntimeTerminalColorPush } from '@/runtime/hosted-terminals/streams/remote-runtime-terminal-color-push'
import { resetAgentHookCompletionNotificationCoordinators } from '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import { useAppStore } from '@/store/index'
import { registerAgentStatusIpcBridge } from '@/app-shell/ipc-events/agent-status/agent-status-ipc-bridge'
import { registerBackgroundWorktreeRemovalBridge } from '@/app-shell/ipc-events/workspace-catalog/background-worktree-removal-bridge'
import {
  registerBrowserRequestIpcBridge,
  signalBrowserTabRequestsReadyAfterRestore
} from '@/app-shell/ipc-events/browser/browser-request-ipc-bridge'
import { registerBrowserStateIpcBridge } from '@/app-shell/ipc-events/browser/browser-state-ipc-bridge'
import { registerContentCreationIpcBridge } from '@/lib/simulator/launch/content-creation-ipc-bridge'
import { registerDirectSshStateIpcBridge } from '@/app-shell/ipc-events/direct-ssh/direct-ssh-state-ipc-bridge'
import { registerRuntimePortForwardsIpcBridge } from '@/app-shell/ipc-events/runtime-events/runtime-port-forwards-ipc-bridge'
import { registerEphemeralVmLifecycleIpcBridge } from '@/runtime/ephemeral-vm/ephemeral-vm-lifecycle-ipc-bridge'
import { registerMobileAndTerminalCloseIpcBridge } from '@/app-shell/ipc-events/mobile-driver/mobile-terminal-close-ipc-bridge'
import { registerMobileDriverIpcBridge } from '@/app-shell/ipc-events/mobile-driver/mobile-driver-ipc-bridge'
import { registerOrcaProfileAuthIpcBridge } from '@/components/orca-profiles/orca-profile-auth-ipc-bridge'
import { registerPluginViewIpcBridge } from '@/components/plugins/view/plugin-view-ipc-bridge'
import { registerPluginLinkIpcBridge } from '@/components/plugins/declarative/plugin-link-ipc-bridge'
import { registerPreflightWslRetryIpcBridge } from '@/runtime/hosts/wsl/preflight-wsl-retry-ipc-bridge'
import { registerOsMarkdownFileOpenBridge } from '@/app-shell/ipc-events/native-app/os-markdown-file-open-bridge'
import { registerBotDeepLinkIpcBridge } from './bot-deep-link-ipc-bridge'
import { registerProjectCatalogIpcBridge } from '@/app-shell/ipc-events/workspace-catalog/project-catalog-ipc-bridge'
import { registerRateLimitIpcBridge } from '@/app-shell/ipc-events/native-app/rate-limit-ipc-bridge'
import { registerAccountSwitchIpcBridges } from '@/lib/provider-accounts/account-switch-ipc-bridges'
import { registerRuntimeClientIpcBridge } from '@/app-shell/ipc-events/runtime-events/runtime-client-ipc-bridge'
import { startActivityMarkHostSync } from '@/runtime/activity-marks/activity-mark-host-sync'
import {
  noteRemoteActivityMarksChanged,
  stopActivityMarkHostReads
} from '@/runtime/activity-marks/activity-mark-host-reads'
import { startBotItemMarkHostSync } from '@/lib/bot-item-mark-host-sync'
import { registerSessionTabIpcBridge } from '@/app-shell/ipc-events/session-tabs/session-tab-ipc-bridge'
import { registerSettingsAndSidebarIpcBridge } from '@/app-shell/app-commands/settings-sidebar-ipc-bridge'
import { registerQuitAndStopAllSessionsIpcBridge } from '@/app-shell/ipc-events/native-app/quit-and-stop-all-sessions-ipc-bridge'
import { registerBackgroundWorkerPausedIpcBridge } from '@/app-shell/ipc-events/native-app/background-worker-paused-ipc-bridge'
import { registerAppRestartRequestIpcBridge } from '@/app-shell/ipc-events/native-app/app-restart-request-ipc-bridge'
import { registerTabLifecycleIpcBridge } from '@/app-shell/ipc-events/session-tabs/tab-lifecycle-ipc-bridge'
import { registerTerminalPresentationIpcBridge } from '@/app-shell/ipc-events/terminal/terminal-presentation-ipc-bridge'
import { registerTerminalTabMountIpcBridge } from '@/app-shell/ipc-events/terminal/terminal-tab-mount-ipc-bridge'
import { registerPtySourceDisownedIpcBridge } from '@/app-shell/ipc-events/terminal/pty-source-disowned-ipc-bridge'
import { registerTerminalRequestIpcBridge } from '@/app-shell/ipc-events/terminal/terminal-request-ipc-bridge'
import { registerAgentLaunchTabIpcBridge } from '@/lib/agent-session/launch/pane/agent-launch-tab-ipc-bridge'
import { registerTerminalPaneRevealIpcBridge } from '@/app-shell/ipc-events/terminal/terminal-pane-reveal-ipc-bridge'
import { registerAgentPaneActivityIpcBridge } from '@/components/activity/paired-clients/agent-pane-activity-ipc-bridge'
import { registerTerminalUiRoutingIpcBridge } from '@/app-shell/ipc-events/terminal/terminal-ui-routing-ipc-bridge'
import { registerUpdaterStatusIpcBridge } from '@/app-shell/ipc-events/native-app/updater-status-ipc-bridge'
import { createWorktreeEventRuntime } from '@/app-shell/ipc-events/workspace-catalog/worktree-event-runtime'
import { registerWorkspaceShortcutIpcBridge } from '@/app-shell/app-commands/workspace-shortcut-ipc-bridge'
import { registerZoomIpcBridge } from '@/app-shell/ipc-events/native-app/zoom-ipc-bridge'
import { registerWslAccountNoticeIpcBridge } from '@/runtime/hosts/wsl/wsl-account-notice-ipc-bridge'
import { hasNoOwnProjectInWslDistro } from '@/components/wsl-move/wsl-own-distro-projects'
import { setNoOwnWslProjectCheck } from '@/runtime/errors/wsl-bridge-offline-refusal-text'
import { registerWslHostIpcBridge } from '@/runtime/hosts/wsl/wsl-host-ipc-bridge'
import { noteOrchestrationSessionWorkersChanged } from '@/lib/orchestration-session-workers'

function isRuntimeEnvironmentActive(): boolean {
  return Boolean(useAppStore.getState().settings?.activeRuntimeEnvironmentId?.trim())
}
function remountTerminalTabsAwaitingHostHydration(): void {
  const store = useAppStore.getState()
  for (const tabId of getTabIdsAwaitingHostHydrationRemount(store)) {
    store.remountTerminalTabForRecovery(tabId)
  }
}

export function installAppLifetimeIpcEvents(): () => void {
  const unsubs = [
    installBrowserInitializationPresentationLifetime(),
    installAppBrowserClientHostReclaim()
  ]
  if (window.api.ui.onSleepingMailChanged) {
    unsubs.push(window.api.ui.onSleepingMailChanged(applySleepingMailWorktrees))
    // Changes sent while no listener was attached were lost; start from the whole set.
    window.api.ui.requestSleepingMailSnapshot?.()
  }
  const backgroundWakeDispatcher = createBackgroundSleepingAgentWakeDispatcher()
  unsubs.push(backgroundWakeDispatcher.dispose)
  unsubs.push(
    window.api.automations.onChanged((payload) => emitAutomationsChangedWindowEvent(payload))
  )
  // This app's own runtime's bots; a paired server's arrive on its client-event stream.
  unsubs.push(
    window.api.botChanges.onChanged((scope) =>
      emitBotsChangedWindowEvent(LOCAL_EXECUTION_HOST_ID, scope)
    )
  )
  if (!isPairedWebClientWindow()) {
    unsubs.push(
      installSharedBotHostCatalog(followSharedHostsInRepoCatalog(useAppStore)),
      installSharedBotHomeCatalog(useAppStore),
      installSharedBotNewChatSwap(),
      installEndedChatShares()
    )
  }
  unsubs.push(installBotHostListing(useAppStore, isPairedWebClientWindow()))
  for (const stop of [
    window.api.runtime.onOrchestrationSessionWorkersChanged?.(({ sessionId }) =>
      noteOrchestrationSessionWorkersChanged(null, sessionId)
    ),
    window.api.runtime.onPeerMailReturned?.(() =>
      emitPeerMailReturnedWindowEvent(LOCAL_EXECUTION_HOST_ID)
    ),
    window.api.runtime.onMcpServersChanged?.(() =>
      emitMcpServersChangedWindowEvent(LOCAL_EXECUTION_HOST_ID)
    ),
    window.api.runtime.onThreadsChanged?.(() =>
      emitThreadsChangedWindowEvent(LOCAL_EXECUTION_HOST_ID)
    )
  ]) {
    if (stop) {
      unsubs.push(stop)
    }
  }
  unsubs.push(
    window.api.workspaceCleanup.onRunFinished((run) =>
      emitWorkspaceCleanupRunFinishedWindowEvent({ environmentId: null, run })
    ),
    window.api.workspaceCleanup.onCodexHistorySizeChanged(() =>
      emitCodexHistorySizeChangedWindowEvent(LOCAL_EXECUTION_HOST_ID)
    )
  )

  const worktreeRuntime = createWorktreeEventRuntime(unsubs, isRuntimeEnvironmentActive)
  const statusApi = window.api.runtimeEnvironments
  if (statusApi?.onStatusChanged) {
    const availableHosts = new Set<string>()
    const apply = (snapshot: RuntimeHostStatusSnapshot): void => {
      if (snapshot.transport === 'ready' && snapshot.verification === 'verified') {
        if (!availableHosts.has(snapshot.environmentId)) {
          availableHosts.add(snapshot.environmentId)
          window.api.ui.notifySleepingMailAvailability?.(undefined, snapshot.environmentId)
        }
      } else {
        availableHosts.delete(snapshot.environmentId)
      }
      useAppStore.getState().applyRuntimeHostStatusSnapshot(snapshot)
      observeRuntimeHostStatusForPendingRemovals(snapshot)
      remoteRuntimeTerminalColorPush.observeStatusSnapshot(snapshot)
      observeJiraImageHostStatus(snapshot)
    }
    let generation = 0
    let lost = false
    const readStatuses = async (recover = false): Promise<void> => {
      const owner = generation
      if (recover) {
        statusApi.restoreTeammateViews?.()
        await refreshRuntimeEnvironmentCatalog()
        if (owner !== generation) {
          return
        }
      }
      try {
        const snapshots = await statusApi.getStatusSnapshots()
        if (owner === generation) {
          snapshots.forEach(apply)
        }
      } catch (error) {
        if (owner === generation) {
          lost = true
          console.error('Failed to read runtime status snapshots:', error)
        }
      }
    }
    unsubs.push(statusApi.onStatusChanged(apply), () => {
      generation++
    })
    void readStatuses()
    if (window.api.ssh.onBackendConnectionChanged) {
      unsubs.push(
        subscribeAppStoreKeys(
          ['openFiles', 'editorDrafts', 'strandedEditorDrafts'],
          overlay.scheduleRecoveringTexts
        ),
        window.api.ssh.onBackendConnectionChanged((connected) => {
          overlay.onOverlayBackendConnection(connected, useAppStore.getState)
          if (!connected) {
            lost = true
            generation++
            availableHosts.clear()
            disconnectBackendRuntimeHosts(useAppStore.setState)
            disconnectJiraImageHosts()
          } else if (lost) {
            lost = false
            void readStatuses(true)
          }
        })
      )
    }
  }
  const unsubscribeRuntimeEnvironmentStore = registerRuntimeClientIpcBridge(unsubs, worktreeRuntime)
  // Marks for agents on a paired host go to that host, so every device sees the same read and cleared rows.
  unsubs.push(
    startActivityMarkHostSync(noteRemoteActivityMarksChanged),
    stopActivityMarkHostReads,
    startBotItemMarkHostSync()
  )
  registerBackgroundWorktreeRemovalBridge(unsubs)
  setNoOwnWslProjectCheck((distro) => hasNoOwnProjectInWslDistro(useAppStore.getState(), distro))
  if (
    window.api.platform?.get?.().platform === 'win32' ||
    window.api.runtimeEnvironments?.wslHosts !== undefined
  ) {
    registerWslHostIpcBridge(unsubs)
    registerPreflightWslRetryIpcBridge(unsubs)
    registerWslAccountNoticeIpcBridge(unsubs)
  }
  registerRuntimePortForwardsIpcBridge(unsubs)
  registerEphemeralVmLifecycleIpcBridge(unsubs)
  registerProjectCatalogIpcBridge(
    unsubs,
    worktreeRuntime.worktreeChangeRefreshQueue,
    isRuntimeEnvironmentActive,
    remountTerminalTabsAwaitingHostHydration
  )
  registerSettingsAndSidebarIpcBridge(unsubs)
  registerQuitAndStopAllSessionsIpcBridge(unsubs)
  registerAppRestartRequestIpcBridge(unsubs)
  registerBackgroundWorkerPausedIpcBridge(unsubs)
  registerOrcaProfileAuthIpcBridge(unsubs)
  registerWorkspaceShortcutIpcBridge(unsubs)
  registerOsMarkdownFileOpenBridge(unsubs)
  installStageSavesForOtherWindows(unsubs)
  installRemovedWindowTextNotices(unsubs)
  registerBotDeepLinkIpcBridge(unsubs)
  startWindowOwnershipClientSync(unsubs, applyOwnershipSnapshot)
  installWindowOwnershipSelectionSync(unsubs)
  registerWindowOwnershipMovedToast(unsubs)
  installMainWindowViewRoutingListener(unsubs)
  installBotOpenRoutingListener(unsubs)
  installSetWindowSelectionSync(unsubs)
  installWindowOwnershipCreatedElsewhereToast(unsubs)
  installWindowOwnershipAgentLaunchListener(unsubs)
  installWindowOwnershipNotesSendListener(unsubs)
  installEditorOpensFromOtherWindows(unsubs, useAppStore.getState)
  registerWorktreeActivationIpcBridge(unsubs, worktreeRuntime)

  registerTerminalPresentationIpcBridge(unsubs)
  registerTerminalTabMountIpcBridge(unsubs)
  registerTerminalRequestIpcBridge(unsubs)
  registerAgentLaunchTabIpcBridge(unsubs)
  registerPtySourceDisownedIpcBridge(unsubs)
  registerTerminalUiRoutingIpcBridge(unsubs)
  registerTerminalPaneRevealIpcBridge(unsubs)
  registerAgentPaneActivityIpcBridge(unsubs)
  registerSessionTabIpcBridge(unsubs)
  registerMobileAndTerminalCloseIpcBridge(unsubs, backgroundWakeDispatcher.request)
  registerUpdaterStatusIpcBridge(unsubs)
  registerBrowserStateIpcBridge(unsubs)
  registerContentCreationIpcBridge(unsubs, isRuntimeEnvironmentActive)
  registerBrowserRequestIpcBridge(unsubs)
  signalBrowserTabRequestsReadyAfterRestore(unsubs)
  registerTabLifecycleIpcBridge(unsubs)
  registerRateLimitIpcBridge(unsubs)
  registerPluginViewIpcBridge(unsubs)
  registerPluginLinkIpcBridge(unsubs)
  registerAccountSwitchIpcBridges(unsubs)
  const stopDirectSshStateBridge = registerDirectSshStateIpcBridge(unsubs)
  registerZoomIpcBridge(unsubs)
  const agentStatusBridge = registerAgentStatusIpcBridge(unsubs)
  const disposeMobileDriverHydration = registerMobileDriverIpcBridge(unsubs)

  return () => {
    agentStatusBridge.disposeAsyncState()
    disposeMobileDriverHydration()
    unsubscribeRuntimeEnvironmentStore()
    agentStatusBridge.unsubscribeStore()
    unsubs.forEach((unsubscribe) => unsubscribe())
    stopDirectSshStateBridge()
    resetAgentHookCompletionNotificationCoordinators()
  }
}
