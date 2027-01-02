import type { TerminalRestoreStep } from '#shared/backend/backend-desktop-core-contract'
import { ipcMain, type WebContents } from 'electron'
import { abortWhenRendererGone } from '../ipc/renderer-requests/renderer-lifetime-abort'
import { logStartupMilestone } from '../diagnostics/startup-diagnostics'
import { mainProcessState as state } from './main-process-state'
import { parseOpenInMainWindowRequest } from '#shared/window-ownership/main-window-view-request'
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

async function restoreTerminals(sender: WebContents, step: TerminalRestoreStep): Promise<void> {
  const lifetime = state.backend?.role === 'runtime' ? abortWhenRendererGone(sender) : null
  try {
    if (step === 'prepare') {
      await Promise.all([
        state.firstWindowStartupServicesReady,
        state.managedWslCliStartupBarrierReady
      ])
    }
    if (state.core.runtime) {
      const { restoreTerminalsForWindow } =
        await import('./pty-startup/legacy-worker-renderer-recovery')
      return await restoreTerminalsForWindow(state.core.runtime, step, state)
    }
    if (lifetime) {
      const { createBackendDesktopCoreCalls } =
        await import('../ipc/runtime-client/backend-core-calls')
      await createBackendDesktopCoreCalls(state.backend).restoreTerminals(step, lifetime.signal)
    }
  } finally {
    lifetime?.dispose()
  }
}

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
  ipcMain.handle('app:prepareTerminalStartupRestoration', (event) =>
    restoreTerminals(event.sender, 'prepare')
  )
  // Only hosts holding a saved/new structured chat have local rows for the renderer to mirror.
  ipcMain.handle('app:holdsStructuredAgentSessions', () => structuredAgentSessionsHeld())
  onStructuredAgentSessionsHeldChanged((held) => {
    sendToAllFullWindows('app:structuredAgentSessionsHeldChanged', held)
  })
  // Draft restore checks pastes only once; notify when a later sweep removes them.
  subscribeAgentSessionUploadRemoval((uploadDir) => {
    sendToAllFullWindows('app:agentSessionUploadRemoved', uploadDir)
  })
  ipcMain.handle('app:recoverLegacyWorkerTerminalsForRendererStartup', async (event, options) => {
    return restoreTerminals(
      event.sender,
      options?.afterReconnect === true ? 'afterReconnect' : 'beforeReconnect'
    )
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
  ipcMain.handle('ui:consumePendingBotLink', async (event) => {
    const { areHostBotsEnabled } = await import('../bots/access/bot-team-policy')
    // Bots off: the link only brings Orca forward.
    if (!areHostBotsEnabled(state.store?.getSettings() ?? state.nativeSettings?.getSettings())) {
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
    const accountLink = state.deepLinks.consumeAccountLink()
    if (accountLink) {
      return { kind: 'account-link', ...accountLink }
    }
    const botShareId = state.deepLinks.consumeBotShare()
    if (botShareId) {
      return { kind: 'bot-share', shareId: botShareId }
    }
    if (state.backend?.role === 'runtime') {
      const backend = state.backend
      return state.deepLinks.resolveBotLink(async (link) => {
        const lifetime = abortWhenRendererGone(event.sender)
        try {
          const { createBackendDesktopCoreCalls } =
            await import('../ipc/runtime-client/backend-core-calls')
          return await createBackendDesktopCoreCalls(backend).openBotDeepLink(link, lifetime.signal)
        } finally {
          lifetime.dispose()
        }
      })
    }
    const link = state.deepLinks.consumeBotLink()
    if (!link) {
      return null
    }
    if (!state.store) {
      return { kind: 'missing' }
    }
    const { openBotDeepLink } = await import('../bots/links/bot-deep-link-open')
    return openBotDeepLink(state.store, link, state.core.runtime)
  })
  ipcMain.handle('ui:consumePendingQuitAndStopAllSessions', (event) =>
    consumeQuitAndStopAllSessionsRequest(event.sender.id)
  )
  ipcMain.handle('ui:quitAfterStoppingAllSessions', (event, backendIncarnation?: string) =>
    quitAfterRendererStoppedAllSessions(event.sender.id, backendIncarnation)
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
