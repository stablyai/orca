import { app } from 'electron'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import type { SavedBrowserTabsSource } from './tabs-and-windows/browser-extension-discarded-tabs'

// Why a live flag: the Settings switch turns extensions on and off without a restart, so
// every entry point asks at call time.
let supportEnabled = false
let deferredInitOptions: { savedBrowserTabs?: SavedBrowserTabsSource } | null = null
let deferredInitPromise: Promise<void> | null = null

export function setBrowserExtensionSupportEnabled(enabled: boolean): void {
  supportEnabled = enabled
  if (!enabled) {
    deferredInitOptions = null
  }
}

export function isBrowserExtensionSupportEnabled(): boolean {
  return supportEnabled
}

// Held here while startup skips loading the extension graph, so a later Settings
// enable still hands installBrowserExtensionSupport the saved workspace session.
let pendingSavedBrowserTabs: SavedBrowserTabsSource | null = null

export function takePendingSavedBrowserTabs(): SavedBrowserTabsSource | null {
  const pending = pendingSavedBrowserTabs
  pendingSavedBrowserTabs = null
  return pending
}

async function hasInstalledExtensionsManifest(): Promise<boolean> {
  try {
    await access(join(app.getPath('userData'), 'browser-extensions', 'installed.json'))
    return true
  } catch {
    return false
  }
}

/** Materializes deferred extension support on first browser tab or extension IPC access. */
export function ensureBrowserExtensionSupportInitialized(): Promise<void> {
  if (!deferredInitOptions) {
    return deferredInitPromise ?? Promise.resolve()
  }
  const options = deferredInitOptions
  deferredInitOptions = null
  deferredInitPromise = import('./browser-extension-startup')
    .then(({ initializeBrowserExtensionSupport }) => {
      initializeBrowserExtensionSupport({ enabled: supportEnabled, ...options })
    })
    .finally(() => {
      deferredInitPromise = null
    })
  return deferredInitPromise
}

/** Avoid loading the browser-extension startup graph when extensions are disabled or idle with no installs. */
export async function initializeBrowserExtensionSupportIfEnabled(options: {
  enabled: boolean
  savedBrowserTabs?: SavedBrowserTabsSource
  deferWhenIdle?: boolean
}): Promise<void> {
  if (options.enabled) {
    if (options.deferWhenIdle && !(await hasInstalledExtensionsManifest())) {
      pendingSavedBrowserTabs = options.savedBrowserTabs ?? null
      setBrowserExtensionSupportEnabled(true)
      deferredInitOptions = { savedBrowserTabs: options.savedBrowserTabs }
      return
    }
    const { initializeBrowserExtensionSupport } = await import('./browser-extension-startup')
    initializeBrowserExtensionSupport(options)
    return
  }
  pendingSavedBrowserTabs = options.savedBrowserTabs ?? null
  setBrowserExtensionSupportEnabled(false)
  void import('./profile-storage/browser-extension-retired-profile-storage')
    .then(({ removeRetiredBrowserExtensionProfileStorage }) =>
      removeRetiredBrowserExtensionProfileStorage()
    )
    .catch((error: unknown) => {
      console.warn('[browser-extensions] Could not remove retired profile storage:', error)
    })
}

/** English for CLI, chrome.management and logs; the renderer words it from `failure` instead. */
export const BROWSER_EXTENSION_SUPPORT_DISABLED_ERROR =
  'Turn on browser extensions in Settings › Browser › Extensions'
