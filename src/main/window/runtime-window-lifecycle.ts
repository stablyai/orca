import { ipcMain, type BrowserWindow } from 'electron'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import type { AgentListVerdictUpdate } from '../../shared/agent-status/presentation/agent-list-status'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { addFanoutListener } from '../runtime/events/event-listener-fanout'
import { appWindowByKey } from './app-window-registry'
import { createRuntimeRendererNotificationSender } from './renderer-relays/runtime-renderer-notification-sender'
import { registerSleepingMailAvailability } from './renderer-relays/sleeping-mail-window-relay'
import {
  ensureProcessRuntimeNotifier,
  installProcessRuntimeNotifier
} from './runtime-notifier/process-runtime-notifier'
import { registerRendererDocumentNavigation } from './security/renderer-document-navigation'

export { installProcessRuntimeNotifier }

export function registerRuntimeWindowLifecycle(
  mainWindow: BrowserWindow,
  runtime: OrcaRuntimeService
): void {
  const notifierState = ensureProcessRuntimeNotifier(runtime)
  runtime.attachWindow(mainWindow.id)
  const mainWebContents = mainWindow.webContents
  const rendererNotifications = createRuntimeRendererNotificationSender({
    isWindowDestroyed: () => mainWindow.isDestroyed(),
    webContents: mainWebContents,
    onFailure: (reason) => runtime.markGraphReloadFailed(mainWindow.id, reason)
  })
  notifierState.sendersByWindow.set(mainWindow, rendererNotifications.send)
  if (!appWindowByKey(MAIN_WINDOW_KEY)) {
    notifierState.unregisteredMainFallback = mainWindow
  }

  // Only this window's live document speaks for the Agents list; a gone one leaves no verdicts behind.
  const releaseAgentListVerdicts = addFanoutListener(
    ipcMain,
    'agentStatus:listVerdicts',
    (event: Electron.IpcMainEvent, update: AgentListVerdictUpdate | null) => {
      if (event.sender === mainWebContents && event.senderFrame === mainWebContents.mainFrame) {
        runtime.applyAgentListUpdate(update)
      }
    }
  )
  const releaseSleepingMailAvailability = registerSleepingMailAvailability(mainWindow, runtime)
  registerRendererDocumentNavigation(mainWebContents, () => {
    rendererNotifications.onMainFrameReloadStarted()
    runtime.withholdAgentList()
    const fence = runtime.markRendererReloading(mainWindow.id)
    return () => {
      if (fence && runtime.markRendererReloadCancelled(mainWindow.id, fence)) {
        rendererNotifications.onMainFrameReloadCancelled()
      }
      // The surviving document only re-sends on change.
      runtime.restoreAgentList()
    }
  })
  mainWebContents.on('did-finish-load', () => {
    rendererNotifications.onMainFrameLoadFinished()
    // Sleeping-mail changes sent while the page loaded were dropped.
    runtime.resendSleepingMailWorktrees()
  })
  mainWebContents.on('render-process-gone', () => {
    rendererNotifications.onRendererProcessGone()
    runtime.setAgentListPublication(null)
  })
  mainWindow.on('closed', () => {
    releaseAgentListVerdicts()
    releaseSleepingMailAvailability()
    runtime.setAgentListPublication(null)
    rendererNotifications.close()
    notifierState.sendersByWindow.delete(mainWindow)
    if (notifierState.unregisteredMainFallback === mainWindow) {
      notifierState.unregisteredMainFallback = null
    }
    runtime.markGraphUnavailable(mainWindow.id)
  })
}
