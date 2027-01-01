/**
 * Applies changed project proxy settings to already-materialized project browser profiles.
 * Browser modules import Electron at module scope, so they load lazily and stay out of
 * non-Electron consumers such as the RPC catalog generator.
 */
export async function refreshProjectBrowserProxies(): Promise<void> {
  try {
    const [{ getLoadedBrowserSessionRegistry }, { applyBrowserSessionProxies }] = await Promise.all([
      import('../../browser/loaded-browser-singletons'),
      import('../../browser/sessions/proxy/browser-session-proxy')
    ])
    const profiles = getLoadedBrowserSessionRegistry()?.listMaterializedProfiles() ?? []
    if (profiles.length === 0) {
      return
    }
    await applyBrowserSessionProxies(profiles)
  } catch (error) {
    console.warn('[project-proxy] Failed to refresh browser proxy settings', error)
  }
}
