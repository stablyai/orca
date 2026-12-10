import { getBrowserExtensionUpdateSettings } from '../browser-extension-support'
import {
  checkForBrowserExtensionUpdates,
  updatesAllowed
} from './browser-extension-webstore-updater'

const FIRST_CHECK_DELAY_MS = 60_000
const CHECK_INTERVAL_MS = 5 * 60 * 60_000

let started = false

/** Checks shortly after launch and then every five hours, off the startup path. */
export function startBrowserExtensionUpdateChecks(options?: { runImmediately?: boolean }): void {
  if (started) {
    return
  }
  started = true
  let timer: ReturnType<typeof setTimeout> | undefined
  const run = (): void => {
    timer = undefined
    if (updatesAllowed()) {
      void checkForBrowserExtensionUpdates()
      timer = setTimeout(run, CHECK_INTERVAL_MS).unref()
    }
  }
  const sync = (): void => {
    clearTimeout(timer)
    timer = updatesAllowed() ? setTimeout(run, FIRST_CHECK_DELAY_MS).unref() : undefined
  }
  getBrowserExtensionUpdateSettings()?.onSettingsChanged((updates) => {
    if ('privacyModeEnabled' in updates) {
      sync()
    }
  })
  if (options?.runImmediately) {
    run()
  } else {
    sync()
  }
}
