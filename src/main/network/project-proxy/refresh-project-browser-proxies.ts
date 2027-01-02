/**
 * Applies changed project proxy settings to already-materialized project browser profiles.
 * Browser modules import Electron at module scope, so they load lazily and stay out of
 * non-Electron consumers such as the RPC catalog generator.
 */
let forwardRefresh: (() => Promise<void>) | null = null

/**
 * Backend-owned mode saves settings in the backend process while managed browser sessions live
 * in Electron main, so the backend forwards the refresh instead of applying it locally.
 */
export function setProjectProxyRefreshForwarder(forwarder: (() => Promise<void>) | null): void {
  forwardRefresh = forwarder
}

export async function refreshProjectBrowserProxies(): Promise<void> {
  if (forwardRefresh) {
    try {
      await forwardRefresh()
    } catch (error) {
      console.warn('[project-proxy] Failed to forward browser proxy refresh', error)
    }
    return
  }
  try {
    const [{ getLoadedBrowserSessionRegistry }, { applyBrowserSessionProxies }] = await Promise.all(
      [
        import('../../browser/loaded-browser-singletons'),
        import('../../browser/sessions/proxy/browser-session-proxy')
      ]
    )
    const profiles = getLoadedBrowserSessionRegistry()?.listMaterializedProfiles() ?? []
    if (profiles.length === 0) {
      return
    }
    await applyBrowserSessionProxies(profiles)
  } catch (error) {
    console.warn('[project-proxy] Failed to refresh browser proxy settings', error)
  }
}
