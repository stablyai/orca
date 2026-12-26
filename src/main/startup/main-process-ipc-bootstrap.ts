import { ipcMain } from 'electron'
import { logStartupMilestone } from '../diagnostics/startup-diagnostics'
import { mainProcessState as state } from './main-process-state'
import { parseOpenInMainWindowRequest } from '../../shared/window-ownership/main-window-view-request'
import { registerDesktopCoreOwnerIpcHandlers } from '../ipc/desktop-core-owner-setting-ipc'
import { isFullTrustRendererSender } from '../ipc/renderer-requests/main-renderer-sender-trust'
import { sendToAllFullWindows } from '../window/app-window-routing'
import { mainWindow } from '../window/app-window-registry'
import {
  consumePendingOpenMainView,
  consumeQuitAndStopAllSessionsRequest,
  openAppViewInMainWindow,
  quitAfterRendererStoppedAllSessions
} from './main-window/main-window-actions'
import {
  onStructuredAgentSessionsHeldChanged,
  structuredAgentSessionsHeld
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { subscribeAgentSessionUploadRemoval } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'

export function registerMainProcessIpcHandlers(): void {
  registerDesktopCoreOwnerIpcHandlers()
  ipcMain.handle('app:awaitFirstWindowStartupServices', async () => {
    await Promise.all([
      state.firstWindowStartupServicesReady,
      state.managedWslCliStartupBarrierReady
    ])
  })
  // Git needs shell PATH/WSL registration, not daemon/hooks; separate barriers keep worktree hydration off terminal startup.
  ipcMain.handle('app:awaitGitEnvironmentStartupBarrier', async () => {
    await Promise.all([state.shellPathReady, state.managedWslCliStartupBarrierReady])
  })
  ipcMain.handle('app:prepareTerminalStartupRestoration', async () => {
    await Promise.all([
      state.firstWindowStartupServicesReady,
      state.managedWslCliStartupBarrierReady
    ])
    await state.core.runtime?.prepareStructuredAgentSessionStartupRestoration()
  })
  // Only hosts holding a saved/new structured chat have local rows for the renderer to mirror.
  ipcMain.handle('app:holdsStructuredAgentSessions', () => structuredAgentSessionsHeld())
  onStructuredAgentSessionsHeldChanged((held) => {
    sendToAllFullWindows('app:structuredAgentSessionsHeldChanged', held)
  })
  // Draft restore checks pastes only once; notify when a later sweep removes them.
  subscribeAgentSessionUploadRemoval((uploadDir) => {
    sendToAllFullWindows('app:agentSessionUploadRemoved', uploadDir)
  })
  ipcMain.handle('app:recoverLegacyWorkerTerminalsForRendererStartup', async (_event, options) => {
    if (!state.core.runtime) {
      return
    }
    const { recoverLegacyWorkerTerminalsForRendererStartup } =
      await import('./pty-startup/legacy-worker-renderer-recovery')
    return recoverLegacyWorkerTerminalsForRendererStartup({
      firstWindowStartupServicesReady: state.firstWindowStartupServicesReady,
      managedWslCliStartupBarrierReady: state.managedWslCliStartupBarrierReady,
      localPtyProviderStartupReady: state.localPtyProviderStartupReady,
      reconcile: async () => {
        try {
          await state.core.runtime?.parts.recovery.refreshRestoredOrchestrationAuthority()
          return await state.core.runtime?.parts.recovery.reconcileLegacyWorkerTerminals({
            materializeRenderer: true
          })
        } finally {
          // Main adopts unshown terminals after worker recovery attempts, even failures; the window no longer does.

          const { placeUnshownLiveTerminalsBestEffort } =
            await import('../runtime/terminal/adoption/unshown-live-terminal-placement')
          await placeUnshownLiveTerminalsBestEffort(state.core.runtime)
        }
      },
      onDeferredRecoveryError: (error) => {
        console.warn('[orchestration] legacy worker provider-ready recovery failed', error)
      }
    }).finally(() => {
      // Only the pass after terminal reconnect leaves every restored worker terminal resolvable.
      if (options?.afterReconnect === true) {
        state.core.runtime?.startupWorkerAuthority.finish()
        void state.core.runtime?.parts.recovery.reportWorkerStopsAcrossRestartOnce()
      }
    })
  })
  // Legacy Settings pull now rides the unified pendingOpenMainView queue.
  ipcMain.handle('ui:consumePendingOpenSettings', () => false)
  ipcMain.handle('ui:openInMainWindow', async (event, rawRequest: unknown) => {
    if (!isFullTrustRendererSender(event.sender)) {
      throw new Error('Unauthorized ui:openInMainWindow sender')
    }
    const request = parseOpenInMainWindowRequest(rawRequest)
    if (!request) {
      return { ok: false }
    }
    return { ok: await openAppViewInMainWindow(request) }
  })
  ipcMain.handle('ui:consumePendingOpenMainView', (event) => {
    if (!isFullTrustRendererSender(event.sender)) {
      throw new Error('Unauthorized ui:consumePendingOpenMainView sender')
    }
    return consumePendingOpenMainView(event.sender.id)
  })
  ipcMain.handle('ui:consumePendingSkillShare', () => state.deepLinks.consumeSkillShare())
  ipcMain.handle('ui:consumePendingBotLink', async () => {
    const { areHostBotsEnabled } = await import('../bots/access/bot-team-policy')
    // Bots off: the link only brings Orca forward.
    if (!areHostBotsEnabled(state.store?.getSettings())) {
      state.deepLinks.discardConnectorLinks()
      state.deepLinks.consumeBotLink()
      return null
    }
    // Rides the bot link's doorbell; the renderer pulls again for any link pending beside it.
    const connectorLink = state.deepLinks.consumeConnectorLink()
    if (connectorLink) {
      return { kind: 'connector-link', ...connectorLink }
    }
    const accessRequest = state.deepLinks.consumeAccessRequest()
    if (accessRequest) {
      return { kind: 'access-request', ...accessRequest }
    }
    const botShareId = state.deepLinks.consumeBotShare()
    if (botShareId) {
      return { kind: 'bot-share', shareId: botShareId }
    }
    const link = state.deepLinks.consumeBotLink()
    if (!link) {
      return null
    }
    if (!state.store) {
      return { kind: 'missing' }
    }
    const { openBotDeepLink } = await import('../bots/links/bot-deep-link-open')
    return openBotDeepLink(state.store, link, async (sessionId) => {
      if (!state.core.runtime) {
        return []
      }
      const { readSessionWorkers } =
        await import('../runtime/rpc/methods/orchestration/worker/session-workers-method')
      return readSessionWorkers(state.core.runtime, sessionId, { connectorOnly: true })
    })
  })
  ipcMain.handle('ui:consumePendingQuitAndStopAllSessions', (event) =>
    consumeQuitAndStopAllSessionsRequest(event.sender.id)
  )
  ipcMain.handle('ui:quitAfterStoppingAllSessions', (event) =>
    quitAfterRendererStoppedAllSessions(event.sender.id)
  )
  ipcMain.handle('ui:consumePendingPluginInstallLink', () => state.pluginInstallLinks.consume())
  // Pull delivers built-ins immediately and dispatches plugin candidates independently.
  ipcMain.handle('ui:consumePendingMarkdownFileOpens', async (event) => {
    const isCurrentMainSender = (): boolean => {
      const currentMain = mainWindow()
      return (
        !event.sender.isDestroyed() &&
        event.senderFrame === event.sender.mainFrame &&
        currentMain !== null &&
        currentMain.webContents.id === event.sender.id
      )
    }
    if (!isCurrentMainSender()) {
      return []
    }
    state.osDocumentOpenListenerReady = true
    const builtInPaths = state.osOpenedDocuments.consumeBuiltIn()
    const { publishOsOpenedDocumentsForState } =
      await import('./open-routing/os-opened-plugin-editors')
    const restoreIfStale = (): boolean => {
      if (isCurrentMainSender() && state.osDocumentOpenListenerReady) {
        return false
      }
      if (builtInPaths.length > 0) {
        state.osOpenedDocuments.restore(builtInPaths)
        if (state.osDocumentOpenListenerReady) {
          publishOsOpenedDocumentsForState(state, mainWindow)
        }
      }
      return true
    }
    if (restoreIfStale()) {
      return []
    }
    publishOsOpenedDocumentsForState(state, mainWindow)
    if (builtInPaths.length === 0) {
      return []
    }
    try {
      const { resolveOsOpenedDocuments } = await import('./open-routing/os-opened-documents')
      const documents = await resolveOsOpenedDocuments(builtInPaths)
      if (restoreIfStale()) {
        return []
      }
      return documents
    } catch (error) {
      // Restore undelivered paths so a later renderer mount can retry.
      state.osOpenedDocuments.restore(builtInPaths)
      throw error
    }
  })
  ipcMain.handle(
    'app:startupDiagnostic',
    (_event, event: string, details?: Record<string, unknown>) => {
      if (!state.startupDiagnosticsEnabled || !event.startsWith('renderer-')) {
        return
      }
      logStartupMilestone(event, details && typeof details === 'object' ? details : {})
    }
  )
}
