import { createLocalPtyStartupPromises } from './provider/local-startup-promises'

import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { LocalPtyProvider } from '../../providers/local-pty/local-pty-provider'
import { DegradedDaemonPtyProvider } from '../../daemon/providers/routing/degraded-daemon-pty-provider'
import type { TerminalStartupCwdMissingDirFallback } from '../../../shared/shell/launch/terminal-startup-cwd'
import { localProvider } from '../../providers/pty/registry'
import { finishPtyShutdown } from './provider/liveness'
import type { GetSelectedCodexHomePath, PrepareClaudeAuth } from '../../pty/host-env/types'
import { installPtyInspectIpcHandlers } from './ipc/inspect'
import { clearPtyIpcChannels } from './ipc/clear-pty-ipc-channels'
import { installPtyCodexSharedServerIpcHandler } from './ipc/codex-shared-server'
import { installPtyClaudeOldTerminalIpcHandler } from './ipc/claude-old-terminal'
import { installPtyClaudeDiffPanelNoticeIpcHandler } from './ipc/claude-diff-panel-notice'
import { installPtyNewerDaemonHoldIpcHandlers } from './ipc/newer-daemon-hold'
import {
  installPtyKillIpcHandler,
  stopReplacedPanePty,
  type PtyKillIpcDeps
} from './ipc/renderer-kill'
import { installPtyWriteIpcHandlers } from './ipc/write'
import { installPtySpawnIpcHandler } from './ipc/spawn'
import { installPtyLeafMoveIpcHandler } from './ipc/leaf-move'
import { invalidateHiddenRendererPtyTail } from './delivery/hidden-transition'
import { installPtyRuntimeController } from './runtime/controller'
import { installPtySnapshotIpcHandlers } from './ipc/snapshot'
import {
  assertWorkspaceAcceptsNewPty as assertWorkspaceAcceptsNewPtyImpl,
  resolvePtySpawnStartupCwd as resolvePtySpawnStartupCwdImpl
} from '../../pty/host-env/spawn-cwd'
import {
  setInvalidatePendingPtyDrainPolicy,
  setInvalidatePendingPtyDrainPriority
} from './delivery/visibility-state'
import { setRebindProviderListeners, setDidFinishLoadHandler } from './provider/listener-lifecycle'
import { clearDidFinishLoadHandler } from './delivery/lifecycle-reset'
import {
  disposeActivePtyWindowHolders,
  isPtyRendererWindowLive
} from './delivery/pty-window-holder'
import {
  createPtyIpcSession,
  type PtyIpcSession,
  type PtyIpcSessionOptions,
  type PtyRendererDelivery
} from './session'
import { sendAdoptedPtySpawnedToRenderer } from './delivery/exit'
import { wirePtyIpcSession } from './delivery/wire-session'
import { configureLocalPtyProvider } from './provider/local-configure'
import { bindProviderListeners } from './provider/bind-listeners'
import { installPtySerializeBufferIpc, settleSerializeRequest } from './ipc/serialize-buffer'
import { installPtyResizeVisibilityIpc } from './ipc/resize-visibility'
import { adoptStablePane } from './pane/adopt-stable'
import { getPtyIpc } from './pty-host-bindings'
import {
  noCodexResumeLaunch,
  prepareCodexResumeHome,
  reconcileSharedRuntimeResumeHome,
  resolveCodexResumeLaunch,
  stripSequencedStartupResumeArgv
} from '../../pty/host-env/codex-resume'
import { ensureLinuxTerminalOrcaCliShimDir } from '../../cli/launchers/linux-terminal-orca-cli-shim'
import { bindTerminalPaneStatusLifecycle } from './pane/terminal-pane-status-lifecycle'

export type InstallPtyIpcArgs = {
  runtime?: OrcaRuntimeService
  getSelectedCodexHomePath?: GetSelectedCodexHomePath
  getSettings?: () => GlobalSettings
  prepareClaudeAuth?: PrepareClaudeAuth
  store?: Store
  options?: PtyIpcSessionOptions
}

let installedPtySession: PtyIpcSession | null = null

/** Process-lifetime PTY IPC installation; re-entrant calls preserve holders and other windows. */
export function installPtyIpc(args: InstallPtyIpcArgs = {}): PtyIpcSession {
  if (installedPtySession) {
    if (args.options) {
      installedPtySession.options = {
        ...installedPtySession.options,
        ...(args.options.isRecoveryReloadInFlight
          ? { isRecoveryReloadInFlight: args.options.isRecoveryReloadInFlight }
          : {}),
        ...(args.options.systemPrefersDark
          ? { systemPrefersDark: args.options.systemPrefersDark }
          : {})
      }
    }
    return installedPtySession
  }

  const { runtime, getSelectedCodexHomePath, getSettings, prepareClaudeAuth, store, options } = args

  if (process.platform === 'linux') {
    const appEnvironment = getAppEnvironment()
    if (appEnvironment.isPackaged()) {
      ensureLinuxTerminalOrcaCliShimDir({ userDataPath: appEnvironment.getPath('userData') })
    }
  }
  const ipcMain = getPtyIpc()
  const startupPromises = createLocalPtyStartupPromises(options)
  const { getLocalPtyProviderStartupPromise } = startupPromises

  clearPtyIpcChannels(ipcMain)

  const session = createPtyIpcSession({
    runtime,
    store,
    getSettings,
    options
  })
  wirePtyIpcSession(session)
  bindTerminalPaneStatusLifecycle(runtime, store)
  configureLocalPtyProvider({
    runtime,
    getSettings,
    getSelectedCodexHomePath,
    trustedTerminalHandleEnv: session.trustedTerminalHandleEnv,
    invalidateHiddenRendererPtyTail: (id) => invalidateHiddenRendererPtyTail(session, id)
  })
  bindProviderListeners(session)
  setRebindProviderListeners(() => bindProviderListeners(session))
  installPtySerializeBufferIpc(session)

  const assertWorkspaceAcceptsNewPty = (
    worktreeId: string | undefined,
    sessionId?: string,
    cwd?: string,
    passiveWslRestore?: boolean,
    connectionId?: string | null
  ): ReturnType<typeof assertWorkspaceAcceptsNewPtyImpl> =>
    assertWorkspaceAcceptsNewPtyImpl(
      store,
      worktreeId,
      sessionId,
      cwd,
      passiveWslRestore,
      connectionId
    )
  const resolvePtySpawnStartupCwd = (
    worktreeId: string | undefined,
    cwd: string | undefined,
    missingDirFallback?: TerminalStartupCwdMissingDirFallback,
    connectionId?: string | null
  ) => resolvePtySpawnStartupCwdImpl(store, worktreeId, cwd, missingDirFallback, connectionId)
  const prepareCodexResumeHomeBound = (
    resumeArgs: Parameters<typeof prepareCodexResumeHome>[1]
  ): ReturnType<typeof prepareCodexResumeHome> =>
    prepareCodexResumeHome(options?.prepareCodexSessionResume, resumeArgs)
  const adoptStablePaneBound = (adoptArgs: Parameters<typeof adoptStablePane>[2]) =>
    adoptStablePane(runtime, store, {
      ...adoptArgs,
      onAdopted: (result) => sendAdoptedPtySpawnedToRenderer(session, result)
    })

  // Resolve by PTY owner so CLI operations also reach remote providers.
  installPtyRuntimeController({
    runtime,
    store,
    adoptStablePane: adoptStablePaneBound,
    ...startupPromises,
    prepareCodexResumeHome: prepareCodexResumeHomeBound,
    resolveCodexResumeLaunch,
    noCodexResumeLaunch,
    reconcileSharedRuntimeResumeHome,
    stripSequencedStartupResumeArgv,
    assertWorkspaceAcceptsNewPty,
    resolvePtySpawnStartupCwd,
    requestSerializedBuffer: session.requestSerializedBuffer,
    shutdownProviderAndDetectExit: session.shutdownProviderAndDetectExit,
    rememberSyntheticKillExit: session.rememberSyntheticKillExit,
    rememberRetiredRejectedPty: session.rememberRetiredRejectedPty,
    sendPtyExitToRenderer: session.sendPtyExitToRenderer,
    sendPtySpawnedToRenderer: session.sendPtySpawnedToRenderer,
    finishPtyShutdown,
    getSettings,
    getSelectedCodexHomePath,
    prepareClaudeAuth,
    options,
    trustedTerminalHandleEnv: session.trustedTerminalHandleEnv,
    retiredRejectedPtyIds: session.retiredRejectedPtyIds,
    resolvePtyHolderWindow: (ptyId) => session.ptyWindowHolders.resolveLiveWindow(ptyId),
    pendingHeldInputWriteByPty: session.pendingHeldInputWriteByPty,
    transitionSpawnHiddenRendererPtyDeliveryState:
      session.transitionSpawnHiddenRendererPtyDeliveryState,
    invalidateHiddenRendererPtyTail: (id) => invalidateHiddenRendererPtyTail(session, id),
    syncPtyBackgroundedDelivery: session.syncPtyBackgroundedDelivery
  })

  installPtySnapshotIpcHandlers({ runtime, pendingData: session.pendingData })
  const killDeps: PtyKillIpcDeps = {
    store,
    runtime,
    ptyWindowHolders: session.ptyWindowHolders,
    getLocalPtyProviderStartupPromise,
    shutdownProviderAndDetectExit: session.shutdownProviderAndDetectExit,
    rememberSyntheticKillExit: session.rememberSyntheticKillExit,
    sendPtyExitToRenderer: session.sendPtyExitToRenderer
  }
  installPtyLeafMoveIpcHandler({ store, runtime })
  installPtySpawnIpcHandler({
    runtime,
    store,
    ptyWindowHolders: session.ptyWindowHolders,
    getSettings,
    getSelectedCodexHomePath,
    prepareClaudeAuth,
    options,
    ...startupPromises,
    adoptStablePane: adoptStablePaneBound,
    assertWorkspaceAcceptsNewPty,
    resolvePtySpawnStartupCwd,
    prepareCodexResumeHome: prepareCodexResumeHomeBound,
    noCodexResumeLaunch,
    resolveCodexResumeLaunch,
    reconcileSharedRuntimeResumeHome,
    stripSequencedStartupResumeArgv,
    transitionSpawnHiddenRendererPtyDeliveryState:
      session.transitionSpawnHiddenRendererPtyDeliveryState,
    trustedTerminalHandleEnv: session.trustedTerminalHandleEnv,
    sendPtySpawnedToRenderer: session.sendPtySpawnedToRenderer,
    syncPtyBackgroundedDelivery: session.syncPtyBackgroundedDelivery,
    stopReplacedPty: (id, options) => stopReplacedPanePty(killDeps, id, options)
  })
  installPtyWriteIpcHandlers({
    ptyWindowHolders: session.ptyWindowHolders,
    pendingHeldInputWriteByPty: session.pendingHeldInputWriteByPty,
    runtime
  })
  installPtyResizeVisibilityIpc(session)
  installPtyInspectIpcHandlers({
    getLocalPtyProviderStartupPromise,
    ptyRecordOf: (ptyId) => runtime?.ptyRecordOf(ptyId)
  })
  installPtyCodexSharedServerIpcHandler({ getLocalPtyProviderStartupPromise })
  installPtyClaudeOldTerminalIpcHandler({ getLocalPtyProviderStartupPromise })
  installPtyClaudeDiffPanelNoticeIpcHandler({ getLocalPtyProviderStartupPromise })
  installPtyNewerDaemonHoldIpcHandlers()
  installPtyKillIpcHandler(killDeps)

  installedPtySession = session
  return session
}

/** Binds a (re)created main window as the default PTY holder without touching other windows. */
export function attachMainPtyWindow(
  mainWindow: PtyRendererDelivery,
  options?: Pick<PtyIpcSessionOptions, 'isRecoveryReloadInFlight'>
): void {
  const session = installedPtySession
  if (!session) {
    throw new Error('PTY IPC must be installed before attaching the main window')
  }
  const isRecovery = options?.isRecoveryReloadInFlight ?? session.options?.isRecoveryReloadInFlight
  session.setDefaultWindow(mainWindow)

  // Only in-process PTYs are reload orphans; daemon sessions intentionally survive.
  clearDidFinishLoadHandler()
  const inProcessProvider = () =>
    localProvider instanceof DegradedDaemonPtyProvider ? localProvider.fallback : localProvider
  const lp = inProcessProvider()
  if (isPtyRendererWindowLive(mainWindow) && lp instanceof LocalPtyProvider) {
    const mainWebContents = mainWindow.webContents
    const canSweep = (id: string) =>
      (session.ptyWindowHolders.resolveLiveWindow(id) ?? mainWindow) === mainWindow
    const finishLoadHandler = () => {
      if (inProcessProvider() === lp) {
        // Keep generations monotonic but skip recovery sweeps until restore re-adopts live PTYs (#5787).
        const generation = lp.advanceGeneration()
        if (!isRecovery?.(mainWebContents.id)) {
          lp.killOrphanedPtys(generation - 1, canSweep)
        }
      }
    }
    setDidFinishLoadHandler(finishLoadHandler, mainWebContents)
    mainWebContents.on('did-finish-load', finishLoadHandler)
  }
}

/** Detaches the main window slot on close; ignores late close of an already-replaced window. */
export function detachMainPtyWindow(expectedWindow?: PtyRendererDelivery): void {
  const session = installedPtySession
  if (
    !session ||
    (expectedWindow && session.ptyWindowHolders.getDefaultSlot()?.window !== expectedWindow)
  ) {
    return
  }
  clearDidFinishLoadHandler()
  session.setDefaultWindow(null)
}

/** Tears down the process-lifetime PTY IPC session (used by test harnesses). */
export function disposePtyIpc(): void {
  clearDidFinishLoadHandler()
  const session = installedPtySession
  installedPtySession = null
  if (!session) {
    return
  }
  if (session.flushTimer) {
    clearTimeout(session.flushTimer)
    session.flushTimer = null
  }
  session.syntheticKillExitPtyIds.forEach(({ cleanupTimer }) => clearTimeout(cleanupTimer))
  session.syntheticKillExitPtyIds.clear()
  session.retiredRejectedPtyIds.forEach((cleanupTimer) => clearTimeout(cleanupTimer))
  session.retiredRejectedPtyIds.clear()
  session.producerFlowControl.releaseAll()
  session.pendingHeldInputWriteByPty.clear()
  for (const requestId of session.pendingSerializeRequests.keys()) {
    settleSerializeRequest(session, requestId, null)
  }
  session.clearPendingPtyData()
  setRebindProviderListeners(null)
  setInvalidatePendingPtyDrainPriority(() => {})
  setInvalidatePendingPtyDrainPolicy(() => {})
  disposeActivePtyWindowHolders()
}
