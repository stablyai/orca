import { ipcMain, type BrowserWindow } from 'electron'
import type { AgentListVerdictUpdate } from '../../shared/agent-status/presentation/agent-list-status'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { addFanoutListener } from '../runtime/events/event-listener-fanout'
import { registerSleepingMailAvailability } from './renderer-relays/sleeping-mail-window-relay'
import {
  clearProcessRuntimeNotifier,
  ensureProcessRuntimeNotifier
} from './runtime-notifier/process-runtime-notifier'
import {
  createElectronRuntimeNotifierWindows,
  getRuntimeTrackedWindowSet
} from './runtime-tracked-windows'
import { registerRendererDocumentNavigation } from './security/renderer-document-navigation'

let runtimeNotifierTokenCounter = 0
let activeRuntimeNotifierToken: number | null = null

function claimRuntimeNotifier(runtime: OrcaRuntimeService) {
  const notifierToken = ++runtimeNotifierTokenCounter
  activeRuntimeNotifierToken = notifierToken
  return {
    isActive: () => activeRuntimeNotifierToken === notifierToken,
    onAllClosed: () => {
      clearProcessRuntimeNotifier(runtime)
      activeRuntimeNotifierToken = null
    }
  }
}

/** A full window opened after every tracked one closed gets runtime delivery back; main re-binds when it opens. */
export function resumeRuntimeWindowTracking(runtime: OrcaRuntimeService): void {
  if (activeRuntimeNotifierToken !== null) {
    return
  }
  const trackedWindows = getRuntimeTrackedWindowSet(runtime)
  trackedWindows.bindWithoutMainWindow(claimRuntimeNotifier(runtime))
  ensureProcessRuntimeNotifier(runtime, createElectronRuntimeNotifierWindows(trackedWindows))
}

export function registerRuntimeWindowLifecycle(
  mainWindow: BrowserWindow,
  runtime: OrcaRuntimeService
): void {
  const trackedWindows = getRuntimeTrackedWindowSet(runtime)
  const main = trackedWindows.bindMainWindow(mainWindow, claimRuntimeNotifier(runtime))
  ensureProcessRuntimeNotifier(runtime, createElectronRuntimeNotifierWindows(trackedWindows))

  const { graphLifecycle } = runtime.parts.graph
  const mainWebContents = mainWindow.webContents
  const rendererNotifications = main.notifications
  // Only this window's live document speaks for the Agents list; a gone one leaves no verdicts behind.
  const releaseAgentListVerdicts = addFanoutListener(
    ipcMain,
    'agentStatus:listVerdicts',
    (event: Electron.IpcMainEvent, update: AgentListVerdictUpdate | null) => {
      if (event.sender === mainWebContents && event.senderFrame === mainWebContents.mainFrame) {
        runtime.parts.events.agentList.apply(update)
      }
    }
  )
  const releaseSleepingMailAvailability = registerSleepingMailAvailability(
    mainWindow,
    runtime.parts.resume,
    ipcMain
  )
  registerRendererDocumentNavigation(mainWebContents, () => {
    rendererNotifications.onMainFrameReloadStarted()
    runtime.parts.events.agentList.withhold()
    const fence = graphLifecycle.markRendererReloading(mainWindow.id)
    return () => {
      if (fence && graphLifecycle.markRendererReloadCancelled(mainWindow.id, fence)) {
        rendererNotifications.onMainFrameReloadCancelled()
      }
      // The surviving document only re-sends on change.
      runtime.parts.events.agentList.restore()
    }
  })
  mainWebContents.on('did-finish-load', () => {
    rendererNotifications.onMainFrameLoadFinished()
    // Sleeping-mail changes sent while the page loaded were dropped.
    runtime.parts.resume.resendSleepingMailWorktrees()
  })
  mainWebContents.on('render-process-gone', () => {
    rendererNotifications.onRendererProcessGone()
    runtime.parts.events.agentList.set(null)
  })
  mainWindow.on('closed', () => {
    releaseAgentListVerdicts()
    releaseSleepingMailAvailability()
    runtime.parts.events.agentList.set(null)
    rendererNotifications.close()
    graphLifecycle.markGraphUnavailable(mainWindow.id)
    trackedWindows.removeMainWindow(mainWindow.id)
  })
}
