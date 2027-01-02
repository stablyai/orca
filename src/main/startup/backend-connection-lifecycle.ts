import {
  setInstalledBunAotRuntimePath,
  setBunAotHelpersHeld
} from '#shared/runtime/desktop-bun-aot-runtime'
import { forwardBackendAppearance } from '../ipc/runtime-client/backend-appearance'
import { powerMonitor } from 'electron'
import { publishDesktopRelayStatus } from './cloud-startup/main-process-relay-status'
import { AGENT_STATUS_BACKEND_READY } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import { PR_REFRESH_BACKEND_READY } from '../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import type { installBackendBrowserRows } from '../backend-desktop/backend-browser-rows'
import type { registerBackendNotifications } from '../ipc/notifications/backend-notification-bridge'
import { quitAttemptCoordinator } from '../window/quit-attempt-coordinator'
import { deferredMacQuitCancelled, updateInstallAborted } from '../updater/updater-service-slot'
import {
  backendLossRecovery,
  type createBackendProfileRecovery
} from './profile-startup/backend-profile-recovery'
import { isQuittingOrUpdating } from './quit/installed-bundle-restart'
import { forwardFocusAndWslSignalsToBackend } from '../ipc/runtime-client/backend-host-signals'
import { forwardPacedFramesToBackend } from '../ipc/runtime-client/backend-paced-frames'
import { forwardSystemPowerSignalsToBackend } from '../ipc/runtime-client/backend-power'
import type { createBackendNativeUiWrites } from '../ipc/runtime-client/backend-native-ui-writes'
import { installBackendWindowGraphLifecycle } from '../ipc/runtime-client/backend-window-graph-lifecycle'
import { installBackendWorktreeVisibility } from '../ipc/runtime-client/backend-worktree-visibility'
import type { createBackendCoreIpcForwarder } from '../ipc/runtime-client/backend-core-ipc-forwarding'
import type { createBackendRuntimeForwarder } from '../ipc/runtime-client/backend-runtime-forwarding'
import type { createBackendTerminalForwarder } from '../ipc/runtime-client/backend-terminal-forwarding'
import { sendToAllFullWindows, sendToMainWindow } from '../window/app-window-routing'
import type { createBackendWindowHostBridge } from '../window/ownership/backend-window-host-bridge'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { warmDesktopIdleMonitor } from '../notifications/desktop-away-state'
import { registerSystemResumeBroadcast } from '../power/system-resume-broadcast'
import type { startBackendBrowserStartup } from './backend-browser-startup'
import {
  disableDesktopCoreOwnerAfterBackendUnavailable,
  markDesktopCoreOwnerBackendReady
} from './desktop-core-owner-store'
import { mainProcessState as state } from './main-process-state'
import { clearClosedMainEffectDelegateState } from './main-window/closed-main-effect-delegate'

export function installBackendConnectionLifecycle(args: {
  backend: BackendSupervisor
  profileId: string
  recovery: ReturnType<typeof createBackendProfileRecovery>
  forwarder: ReturnType<typeof createBackendRuntimeForwarder>
  coreIpcForwarder: ReturnType<typeof createBackendCoreIpcForwarder>
  terminalForwarder: ReturnType<typeof createBackendTerminalForwarder>
  nativeUiWrites: ReturnType<typeof createBackendNativeUiWrites>
  notifications: ReturnType<typeof registerBackendNotifications>
  backendBrowser: ReturnType<typeof startBackendBrowserStartup>
  browserRows: ReturnType<typeof installBackendBrowserRows>
  windowHostBridge: ReturnType<typeof createBackendWindowHostBridge>
  onIncarnationChanged: (connected: boolean, incarnation?: string | null) => void
}) {
  const {
    backend,
    profileId,
    recovery,
    forwarder,
    coreIpcForwarder,
    terminalForwarder,
    nativeUiWrites,
    notifications,
    backendBrowser,
    browserRows,
    windowHostBridge,
    onIncarnationChanged
  } = args

  const windowGraphLifecycle = installBackendWindowGraphLifecycle(backend, () =>
    visibility.invalidate()
  )
  const visibility = installBackendWorktreeVisibility(backend, windowGraphLifecycle.isLoading)
  const appearanceConnectionChanged = forwardBackendAppearance(backend)
  const publishConnection = (connected: boolean, incarnation?: string | null) => {
    if (connected && state.deepLinks.hasPendingBotLink()) {
      sendToMainWindow('ui:botLinkPending')
    }
    if (!connected) {
      setInstalledBunAotRuntimePath(null)
      setBunAotHelpersHeld(false)
    }
    terminalForwarder.onConnectionChanged(connected)
    appearanceConnectionChanged(connected)
    nativeUiWrites.onConnectionChanged(connected)
    notifications.connectionChanged(connected)
    backendBrowser.onBackendConnectionChanged(connected)
    browserRows.connectionChanged(connected)
    visibility.connectionChanged(connected, forwarder.onCatalogConnectionChanged(connected))
    windowGraphLifecycle.connectionChanged(connected)
    windowHostBridge.onBackendConnectionChanged(connected, incarnation)
    onIncarnationChanged(connected, incarnation)
  }
  const initialConnection = backend.getConnectionState()
  if (initialConnection.connected) {
    markDesktopCoreOwnerBackendReady()
  }
  publishConnection(initialConnection.connected, initialConnection.incarnation)
  const resumeAfterVeto = (): void => {
    if (!isQuittingOrUpdating()) {
      recovery.onQuitAborted(backend)
    }
  }
  const unregisterQuit = quitAttemptCoordinator.registerParticipant({
    onQuitAttemptAborted: resumeAfterVeto
  })
  const unsubscribeInstall = updateInstallAborted.subscribe(resumeAfterVeto)
  const unsubscribeMacQuit = deferredMacQuitCancelled.subscribe(resumeAfterVeto)
  const unsubscribeBackendState = backend.onConnectionStateChanged((next) => {
    if (!next.connected) {
      publishDesktopRelayStatus('offline')
    }
    if (next.phase === 'reconnecting' || next.phase === 'unavailable') {
      const reason = backendLossRecovery(getProfileUserDataPath(), profileId)
      if (recovery.onLoss(backend, reason, isQuittingOrUpdating())) {
        return
      }
    }
    publishConnection(next.connected, next.incarnation)
    if (next.connected) {
      markDesktopCoreOwnerBackendReady()
    }
    if (!next.connected) {
      forwarder.clearActiveAiVaultScanProgress()
      forwarder.advancePRRefreshSequenceEpoch()
      clearClosedMainEffectDelegateState()
      state.agentAwakeService?.setStatuses([])
      state.agentAwakeService?.clearWslHostStatuses()
      if (next.unavailable && !state.isQuitting) {
        disableDesktopCoreOwnerAfterBackendUnavailable()
      }
    } else if (next.incarnation) {
      clearClosedMainEffectDelegateState()
      coreIpcForwarder.refreshBunRuntimeStatus(next.incarnation)
      sendToAllFullWindows(PR_REFRESH_BACKEND_READY, next.incarnation)
      sendToAllFullWindows('mobile:devicesChanged')
      sendToAllFullWindows(AGENT_STATUS_BACKEND_READY, next.incarnation)
    }
  })
  if (process.platform === 'win32') {
    void state.initialProxyApplicationReady.then(async () => {
      const { startWslHostsPolicyLiveUpdates } =
        await import('../wsl/host-lifecycle/wsl-hosts-policy-live-update')
      startWslHostsPolicyLiveUpdates()
    })
  }
  const disposeFocusAndWslSignals = forwardFocusAndWslSignalsToBackend(
    backend,
    () => state.isQuitting
  )
  const disposePowerSignals = forwardSystemPowerSignalsToBackend(backend, () => state.isQuitting)
  const disposePacedFrames = forwardPacedFramesToBackend(backend)
  state.unsubscribeSystemResumeBroadcast = registerSystemResumeBroadcast()
  warmDesktopIdleMonitor(powerMonitor)

  return {
    windowGraphLifecycle,
    visibility,
    appearanceConnectionChanged,
    unregisterQuit,
    unsubscribeInstall,
    unsubscribeMacQuit,
    unsubscribeBackendState,
    disposeFocusAndWslSignals,
    disposePowerSignals,
    disposePacedFrames
  }
}
