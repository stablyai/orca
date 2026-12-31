import {
  DNS_PREFETCH_DISABLED_ARGUMENT,
  ORCA_BROWSER_GUEST_WEB_PREFERENCES
} from '#shared/browser/guest-lifecycle/browser-guest-web-preferences'

// Derived by Electron from the embedder (zoom follows the host window); everything else is pinned.
const PLUGIN_FRAME_GUEST_INHERITED_PREFERENCES: ReadonlySet<string> = new Set(['zoomFactor'])

/** Renderer markup is a request: main drops every preference it did not pin, then pins its set. */
export function hardenPluginFrameGuestPreferences(
  webPreferences: Electron.WebPreferences,
  preload: string,
  partition: string
): void {
  // Allowlist, not denylist: a preference Electron adds later cannot reach a plugin guest unreviewed.
  for (const key of Object.keys(webPreferences)) {
    if (!PLUGIN_FRAME_GUEST_INHERITED_PREFERENCES.has(key)) {
      Reflect.deleteProperty(webPreferences, key)
    }
  }
  // Why not a typed field: Electron derives it from `allowpopups` before this event.
  Object.assign(webPreferences, { disablePopups: true })
  Object.assign(webPreferences, pluginFramePreferences(), { partition, preload })
}

/** Offscreen captures use the same restrictions without a bridge to the plugin worker. */
export function pluginFramePreferences(): Electron.WebPreferences {
  return {
    ...ORCA_BROWSER_GUEST_WEB_PREFERENCES,
    additionalArguments: [DNS_PREFETCH_DISABLED_ARGUMENT],
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    nodeIntegrationInWorker: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    javascript: true,
    plugins: false,
    navigateOnDragDrop: false,
    spellcheck: false,
    // Plugins have Orca's own UI for prompts; alert/confirm would block the guest silently.
    disableDialogs: true,
    enableBlinkFeatures: '',
    disableBlinkFeatures: ''
  }
}
