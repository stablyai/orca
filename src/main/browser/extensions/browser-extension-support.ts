import { access, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { app, ipcMain } from 'electron'
import { BROWSER_EXTENSION_WEB_STORE_CHANNEL } from '#shared/browser/extensions/browser-extension-channels'
import type { SavedBrowserTabsSource } from './tabs-and-windows/browser-extension-discarded-tabs'
import { isFileMissing } from '#shared/errors/errno-code'

const BROWSER_EXTENSIONS_DIR_NAME = 'browser-extensions'
const RETIRED_PROFILES_FILE = 'retired-profile-storage.json'

// Why a live flag: the Settings switch turns extensions on and off without a restart, so
// every entry point asks at call time.
let supportEnabled: boolean | undefined
let canEnable: (() => boolean) | undefined
let supportGeneration = 0
let deferredStartupPending = false
let deferredStartupPromise: Promise<void> | null = null

export function setBrowserExtensionSupportPolicy(policy: () => boolean): void {
  canEnable = policy
}

export function setBrowserExtensionSupportEnabled(enabled: boolean): void {
  supportEnabled = enabled
  if (!enabled) {
    supportGeneration += 1
    deferredStartupPending = false
  }
}

export function clearBrowserExtensionStartupDeferred(): void {
  deferredStartupPending = false
}

// Switching must still unload configured sessions when policy has already denied access.
export function getConfiguredBrowserExtensionSupport(): boolean | undefined {
  return supportEnabled
}

export function isBrowserExtensionSupportEnabled(): boolean {
  return supportEnabled === true && (canEnable?.() ?? true)
}

export function getBrowserExtensionSupportGeneration(): number | null {
  return isBrowserExtensionSupportEnabled() ? supportGeneration : null
}

// Held here while startup skips loading the extension graph, so a later Settings
// enable still hands installBrowserExtensionSupport the saved workspace session.
let pendingSavedBrowserTabs: SavedBrowserTabsSource | null = null

export function takePendingSavedBrowserTabs(): SavedBrowserTabsSource | null {
  const pending = pendingSavedBrowserTabs
  pendingSavedBrowserTabs = null
  return pending
}

export async function hasPersistedBrowserExtensionFiles(): Promise<boolean> {
  try {
    return (await readdir(join(app.getPath('userData'), BROWSER_EXTENSIONS_DIR_NAME))).length > 0
  } catch (error) {
    return !isFileMissing(error)
  }
}

async function hasRetiredExtensionProfileStorage(): Promise<boolean> {
  try {
    await access(join(app.getPath('userData'), BROWSER_EXTENSIONS_DIR_NAME, RETIRED_PROFILES_FILE))
    return true
  } catch (error) {
    return !isFileMissing(error)
  }
}

/** Loads the browser-extension runtime once if startup deferred it for a clean profile. */
export function ensureBrowserExtensionSupportInitialized(): Promise<void> {
  if (!deferredStartupPending || !isBrowserExtensionSupportEnabled()) {
    return Promise.resolve()
  }
  if (!deferredStartupPromise) {
    deferredStartupPromise = import('./browser-extension-startup')
      .then(({ ensureBrowserExtensionSupportLoaded }) => {
        if (!isBrowserExtensionSupportEnabled()) {
          deferredStartupPromise = null
          return
        }
        deferredStartupPending = false
        ensureBrowserExtensionSupportLoaded({
          savedBrowserTabs: takePendingSavedBrowserTabs() ?? undefined
        })
      })
      .catch((error) => {
        deferredStartupPromise = null
        throw error
      })
  }
  return deferredStartupPromise
}

/** Avoid loading the browser-extension startup graph when extensions are disabled or unused. */
export async function initializeBrowserExtensionSupportIfEnabled(options: {
  enabled: boolean
  attachToOpenPages?: boolean
  savedBrowserTabs?: SavedBrowserTabsSource
}): Promise<void> {
  if (options.enabled) {
    const startup = (await hasPersistedBrowserExtensionFiles())
      ? await import('./browser-extension-startup')
      : null
    if (canEnable && !canEnable()) {
      return
    }
    if (startup) {
      deferredStartupPending = false
      if (options.attachToOpenPages) {
        startup.ensureBrowserExtensionSupportLoaded(options)
      } else {
        startup.initializeBrowserExtensionSupport(options)
      }
      return
    }
    pendingSavedBrowserTabs = options.savedBrowserTabs ?? null
    setBrowserExtensionSupportEnabled(true)
    deferredStartupPending = true
    ipcMain.removeHandler(BROWSER_EXTENSION_WEB_STORE_CHANNEL)
    ipcMain.handle(BROWSER_EXTENSION_WEB_STORE_CHANNEL, async (event, request: unknown) => {
      await ensureBrowserExtensionSupportInitialized()
      const { handleChromeWebStoreBridgeRequest } =
        await import('./web-store/browser-extension-webstore-bridge-host')
      return handleChromeWebStoreBridgeRequest(event, request)
    })
    return
  }
  pendingSavedBrowserTabs = options.savedBrowserTabs ?? null
  setBrowserExtensionSupportEnabled(false)
  if (await hasRetiredExtensionProfileStorage()) {
    void import('./profile-storage/browser-extension-retired-profile-storage')
      .then(({ removeRetiredBrowserExtensionProfileStorage }) =>
        removeRetiredBrowserExtensionProfileStorage()
      )
      .catch((error: unknown) => {
        console.warn('[browser-extensions] Could not remove retired profile storage:', error)
      })
  }
}

/** English for CLI, chrome.management and logs; the renderer words it from `failure` instead. */
export const BROWSER_EXTENSION_SUPPORT_DISABLED_ERROR =
  'Turn on browser extensions in Settings › Browser › Extensions'
