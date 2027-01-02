import { forgetWindowLayoutCopies } from '../../lib/workspace/persistence/main-owned-session-saves'
import { registerSessionWriteBaselineRunner } from '../../lib/workspace/persistence/window-layout-copy-state'
import { registerSessionWriteFlush } from '../../lib/workspace/persistence/open-draft-save'
import { useEffect } from 'react'
import { useAppStore } from '../../store/index'
import { dropDepartedWslMovedFolderChats } from '../../store/repos/wsl-moved-folder-chat-departure'
import {
  readMovedInWslHostSession,
  showMovedInWslFolderChats,
  wslMovedFoldersUnsavedOnHost
} from '../../store/repos/wsl-moved-local-session-rows'
import { subscribeWorkspaceSessionHostWrites } from '../../lib/workspace/persistence/workspace-session-host-write-subscriber'
import { createWindowOwnershipMoveInRehydrator } from '@/app-shell/window-ownership/window-ownership-move-in-rehydrator'
import { installWindowOwnershipReleaseListener } from '@/app-shell/window-ownership/window-ownership-release-listener'
import { buildActiveViewUnloadPatch } from '../startup/active-view-persist'
import {
  isIntentionalAppRestartInProgress,
  registerUpdaterBeforeUnloadBypass
} from '../updates/updater-beforeunload'
import {
  buildWorkspaceSessionPayload,
  shouldPersistWorkspaceSession
} from '../../lib/workspace/persistence/workspace-session'
import { buildWorkspaceSessionHostSnapshots } from '../../lib/workspace/persistence/workspace-session-host-persistence'
import { windowAcknowledgedSessionEntries } from '../../lib/workspace/persistence/workspace-session-acknowledged-entries'
import {
  createShutdownCheckpointBeforeUnloadHandler,
  createShutdownCheckpointGuard
} from '../shutdown/shutdown-checkpoint-guard'
import { showShutdownCheckpointFailureToast } from '../shutdown/shutdown-checkpoint-failure-toast'
import { isPairedWebClientWindow } from '../chrome/desktop-window-chrome'
import { createShutdownCheckpointPersist } from '../shutdown/shutdown-checkpoint-persist'
import { filesToAskAboutOnClose } from '@/store/slices/editor/closing/files-to-ask-about-on-close'
import { shutdownBufferCaptures } from '@/store/terminals/sleep/shutdown-buffer-captures'
import {
  dispatchWindowCloseRequest,
  isWindowCloseCheckpointInProgress
} from '../shutdown/window-close-request-coordinator'
import {
  ORCA_APP_RESTART_ABORTED_EVENT,
  ORCA_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT
} from '#shared/updater/updater-renderer-events'
import {
  ORCA_NATIVE_UNLOAD_FAILED_EVENT,
  ORCA_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT,
  ORCA_RENDERER_SHUTDOWN_CHECKPOINT_RENEW_EVENT,
  ORCA_RENDERER_UNLOAD_PREVENTED_EVENT
} from '#shared/app-lifecycle/shutdown/renderer-shutdown-events'

// Capture unchanged-skipping resume records each minute to bound hard-kill loss.
const SLEEPING_AGENT_RESUME_CAPTURE_INTERVAL_MS = 60_000

/** Persist renderer sessions through per-host debounced writes and a synchronous shutdown checkpoint. */
export function useAppSessionPersistence(): void {
  useEffect(() => registerUpdaterBeforeUnloadBypass(), [])

  // Subscribe outside React: disk persistence needs no renders on tab/file/browser changes.
  useEffect(() => {
    // A remount starts from whole fields again.
    windowAcknowledgedSessionEntries.forget()

    forgetWindowLayoutCopies()

    let flushPendingSessionWrite: () => Promise<void> = () => Promise.resolve()
    let flushSessionWriteOrThrow: () => Promise<void> = () => Promise.resolve()
    let resumeAfterHold: () => void = () => {}
    let runHydration: (apply: () => void) => void = (apply) => apply()
    const moveInRehydrator = createWindowOwnershipMoveInRehydrator({
      store: useAppStore,
      getSession: (hostId, options) =>
        readMovedInWslHostSession(useAppStore.getState().wslMovedProjects, hostId, options),
      unsaved: {
        among: (session, workspaceKeys) =>
          wslMovedFoldersUnsavedOnHost(
            useAppStore.getState().wslMovedProjects,
            session,
            workspaceKeys
          ),
        show: (hostId, workspaceKeys) =>
          showMovedInWslFolderChats(useAppStore.getState, hostId, workspaceKeys)
      },
      confirmRehydration: (hostId, workspaceKeys) =>
        window.api.session.confirmRehydration?.(hostId, workspaceKeys) ?? Promise.resolve(),
      releaseRehydrationBarrier: (hostId) =>
        window.api.session.releaseRehydrationBarrier?.(hostId) ?? Promise.resolve(),
      acknowledged: windowAcknowledgedSessionEntries,
      onResumeAfterHold: () => resumeAfterHold(),
      runHydration: (apply) => runHydration(apply),
      onError: (hostId, error) =>
        console.warn(`[session] Failed to re-hydrate moved-in partition ${hostId}:`, error)
    })
    const unsubscribePersistence = subscribeWorkspaceSessionHostWrites({
      store: useAppStore,
      api: window.api.session,
      acknowledged: windowAcknowledgedSessionEntries,
      isWriteHeld: moveInRehydrator.isWriteHeld,
      waitForWriteHold: moveInRehydrator.waitForWriteHold,
      onPersistError: (error) => console.warn('[session] Session patch failed:', error),
      onReady: (controls) => {
        flushPendingSessionWrite = controls.flushNow
        flushSessionWriteOrThrow = controls.flushNowOrThrow
        registerSessionWriteFlush(controls.flushNowOrThrow, controls.resendUnkept)
        resumeAfterHold = controls.resumeAfterHold
        runHydration = controls.runHydration
        registerSessionWriteBaselineRunner({
          runHydration: controls.runHydration,
          runUnifiedTabBaselineUpdate: controls.runUnifiedTabBaselineUpdate
        })
      }
    })
    const unsubscribeRelease = installWindowOwnershipReleaseListener({
      flushPendingSessionWrite: () => flushPendingSessionWrite(),
      flushSessionWriteOrThrow: () => flushSessionWriteOrThrow()
    })
    const stopDroppingDeparted = dropDepartedWslMovedFolderChats(useAppStore.getState)
    return () => {
      stopDroppingDeparted()
      registerSessionWriteBaselineRunner(null)
      unsubscribeRelease()
      unsubscribePersistence()
      moveInRehydrator.dispose()
    }
  }, [])

  // Capture renderer-owned state into one synchronous shutdown checkpoint.
  useEffect(() => {
    // Quit can trigger synthetic and native beforeunload. Preserve the first capture before PTY exits unmount panes and empty their buffers.
    const shutdownCheckpointPersist = createShutdownCheckpointPersist({
      shouldCaptureSession: () => shouldPersistWorkspaceSession(useAppStore.getState()),
      captureTerminalBuffers: () => {
        for (const capture of shutdownBufferCaptures.values()) {
          try {
            capture({ includeLocalBuffers: false })
          } catch {
            // Don't let one pane's failure block the rest.
          }
        }
      },
      // Persist in-memory provider session IDs for cold resume after daemon death (#5232); main captures its own panes during quit staging.
      captureSleepingAgentSessions: () => {},
      // Reread after capture setters populate scrollback; the earlier gating snapshot lacks it.
      buildSessionSnapshots: () => {
        const freshState = useAppStore.getState()
        const { snapshots } = buildWorkspaceSessionHostSnapshots(
          // Title-only changes trigger no save, so this is where the shown titles reach disk.
          buildWorkspaceSessionPayload(freshState, { shownTitles: true }),
          freshState
        )
        return snapshots
      },
      buildUiPatch: () => buildActiveViewUnloadPatch(useAppStore.getState()),
      // A text the saved session holds survives the fallback, and nothing can save it to its file.
      hasDirtyOpenFiles: () => filesToAskAboutOnClose(useAppStore.getState()).length > 0,
      // Allow quit fallback too; SIGKILL to escape a blocked quit loses more state (#15352).
      isDegradableShutdownInProgress: () =>
        isIntentionalAppRestartInProgress() || isWindowCloseCheckpointInProgress(),
      stageBeforeUnloadSync: (args) => window.api.app.stageBeforeUnloadSync(args)
    })
    const shutdownCheckpoint = createShutdownCheckpointGuard(
      shutdownCheckpointPersist.run,
      shutdownCheckpointPersist.abandonAttempt
    )
    // Paired web: trusted unloads include tab close/navigation, and the browser's leave prompt already reports the veto.
    const persistBeforeUnload = createShutdownCheckpointBeforeUnloadHandler(
      shutdownCheckpoint,
      isPairedWebClientWindow() ? undefined : () => showShutdownCheckpointFailureToast('reload')
    )
    const reportNativeUnloadFailure = (): void => showShutdownCheckpointFailureToast('reload')
    window.addEventListener(ORCA_NATIVE_UNLOAD_FAILED_EVENT, reportNativeUnloadFailure)
    window.addEventListener('beforeunload', persistBeforeUnload)
    window.addEventListener(
      ORCA_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT,
      shutdownCheckpoint.abortAfterCheckpointFailure
    )
    window.addEventListener(ORCA_RENDERER_SHUTDOWN_CHECKPOINT_RENEW_EVENT, shutdownCheckpoint.renew)
    window.addEventListener(ORCA_APP_RESTART_ABORTED_EVENT, shutdownCheckpoint.abandonAttempt)
    window.addEventListener(
      ORCA_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT,
      shutdownCheckpoint.abandonAttempt
    )
    window.addEventListener(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT, shutdownCheckpoint.abandonAttempt)
    return () => {
      window.removeEventListener(ORCA_NATIVE_UNLOAD_FAILED_EVENT, reportNativeUnloadFailure)
      window.removeEventListener('beforeunload', persistBeforeUnload)
      window.removeEventListener(
        ORCA_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT,
        shutdownCheckpoint.abortAfterCheckpointFailure
      )
      window.removeEventListener(
        ORCA_RENDERER_SHUTDOWN_CHECKPOINT_RENEW_EVENT,
        shutdownCheckpoint.renew
      )
      window.removeEventListener(ORCA_APP_RESTART_ABORTED_EVENT, shutdownCheckpoint.abandonAttempt)
      window.removeEventListener(
        ORCA_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT,
        shutdownCheckpoint.abandonAttempt
      )
      window.removeEventListener(
        ORCA_RENDERER_UNLOAD_PREVENTED_EVENT,
        shutdownCheckpoint.abandonAttempt
      )
    }
  }, [])

  // Hard kills skip beforeunload; periodically retain agent resume IDs, without expensive scrollback capture.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!shouldPersistWorkspaceSession(useAppStore.getState())) {
        return
      }
      useAppStore.getState().captureAllSleepingAgentSessions('periodic')
    }, SLEEPING_AGENT_RESUME_CAPTURE_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [])

  // App remains mounted on Landing, where File→Exit/Ctrl+Q still need a listener (#5144).
  useEffect(() => {
    return window.api.ui.onWindowCloseRequested(dispatchWindowCloseRequest)
  }, [])

  // Periodic scrollback serialization stalled main for seconds (#461); daemon history replaces it (#729). Non-daemon unexpected exits still lose in-session scrollback.
}
