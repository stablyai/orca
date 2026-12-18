import { Notification } from 'electron'
import { runAfterFirstWindowShown } from '../../startup/main-window/first-window-deferral'

// GPU failures can prevent ready-to-show; stay well inside COM's 120s activation timeout.
const REGISTRATION_FALLBACK_MS = 15_000

// COM kills a toast-launched (-Embedding) Orca after 120s unless the activator registers, and
// Electron registers it only when it creates the presenter. Call after app.setAppUserModelId.
export function scheduleWindowsToastActivatorRegistration(): void {
  if (process.platform !== 'win32' || !process.argv.some((arg) => /^[-/]embedding$/i.test(arg))) {
    return
  }
  runAfterFirstWindowShown(() => {
    Notification.isSupported()
  }, REGISTRATION_FALLBACK_MS)
}
