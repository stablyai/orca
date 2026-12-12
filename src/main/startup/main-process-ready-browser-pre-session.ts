import { app } from 'electron'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { SavedBrowserTabsSource } from '../browser/extensions/tabs-and-windows/browser-extension-discarded-tabs'
import type { suppressDevEducationForStore } from './profile-startup/dev-education-suppression'
import { installPreviewProtocolHandlers } from './preview-protocol-handlers'
import { registerLazyDocPreviewGrantHandlers } from '../ipc/register-lazy-doc-preview-grant-handlers'
import { initializeBrowserExtensionSupportIfEnabled } from '../browser/extensions/browser-extension-support'
import { setBrowserNetworkProxySettingsResolver } from '../browser/sessions/proxy/browser-session-proxy'
import { runAfterFirstWindowShown } from './main-window/first-window-deferral'

/** Sets up dev education suppression, preview protocols, proxy resolver, and deferred extension support before browser sessions load. */
export async function initializeReadyBrowserPreSessionServices(options: {
  nativeSettings: NativeSettingsProjection
  store: SavedBrowserTabsSource & Parameters<typeof suppressDevEducationForStore>[0]
  isServeMode: boolean
}): Promise<void> {
  const { nativeSettings, store, isServeMode } = options
  if (!app.isPackaged) {
    const { shouldSuppressDevEducation, suppressDevEducationForStore } =
      await import('./profile-startup/dev-education-suppression')
    if (shouldSuppressDevEducation({ isDev: true })) {
      suppressDevEducationForStore(store)
    }
  }
  // Install the proxy resolver before partitions materialize.
  setBrowserNetworkProxySettingsResolver(() => nativeSettings.getSettings())
  installPreviewProtocolHandlers()
  registerLazyDocPreviewGrantHandlers()
  // Session setup needs the extension support decision before loading profiles; defer loading the heavy extension graph until first window paint.
  await initializeBrowserExtensionSupportIfEnabled({
    enabled: nativeSettings.getSettings().browserExtensionsEnabled !== false,
    savedBrowserTabs: store,
    ...(isServeMode ? {} : { deferInstall: (task) => runAfterFirstWindowShown(task, 5_000) })
  })
}
