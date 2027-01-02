import { isQuittingForUpdate } from '../../updater/updater-service-slot'
import { quitFromUserCommand } from '../main-window/main-window-actions'
import {
  isProcessQuitRequested,
  markProcessQuitRequested,
  quitProcess
} from '../quit/process-quit-request'
import { app, powerMonitor, type Event } from 'electron'

/** macOS native Quit must close serve windows without disconnecting paired clients (#15537). Signals/supervisor/updates mark process quit; shutdown/logout do too so they remain allowed. */
function installServeNativeQuitGuard(deps: {
  platform: NodeJS.Platform
  isQuittingForUpdate: () => boolean
  closeDesktopWindows: () => void
}): void {
  // Only macOS delivers native termination outside our owned app.quit calls.
  if (deps.platform !== 'darwin') {
    return
  }
  // Native logout/shutdown uses the same terminate path; allow it or logout is canceled.
  powerMonitor.on('shutdown', markProcessQuitRequested)
  // Veto before updater/startup listeners begin teardown.
  app.prependListener('before-quit', (event: Event) => {
    if (isProcessQuitRequested() || deps.isQuittingForUpdate()) {
      return
    }
    event.preventDefault()
    deps.closeDesktopWindows()
  })
}

type ServeSignal = 'SIGINT' | 'SIGTERM' | 'SIGHUP'
type SignalListener = (signal: NodeJS.Signals) => void

type ServeSignalSource = {
  on(event: ServeSignal, listener: SignalListener): unknown
  removeListener(event: ServeSignal, listener: SignalListener): unknown
  listeners(event: ServeSignal): SignalListener[]
}

function registerServeSignalHandlers(
  signalSource: ServeSignalSource,
  quitApplication: () => void
): void {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    // After ready, remove every listener to release Node's handle, then re-add so Node reclaims signals Electron replaced.
    const existing = signalSource.listeners(signal)
    for (const listener of existing) {
      signalSource.removeListener(signal, listener)
    }
    for (const listener of existing) {
      signalSource.on(signal, listener)
    }
    // Keep handlers installed across duplicate signals so default termination cannot bypass cleanup.
    signalSource.on(signal, quitApplication)
  }
}

/** Register after ready to reclaim Node signals from Electron native handling; signals terminate serve while user Quit closes desktop windows (#15537). */
export function installServeQuitHandling(): void {
  // Retry app.quit for every signal: renderer beforeunload may have vetoed the previous attempt.
  registerServeSignalHandlers(process, quitProcess)
  installServeNativeQuitGuard({
    platform: process.platform,
    isQuittingForUpdate,
    closeDesktopWindows: quitFromUserCommand
  })
}
