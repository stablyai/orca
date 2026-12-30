import { BROWSER_IDENTITY_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
import type { ElectronServeBrowserProcess } from './electron-serve-browser-process'
import type { RuntimeBrowserIdentity } from '../../../runtime/browser/installation/runtime-browser-commands-factory'

/** The sidecar's own setting fixes its pages' identity at launch, so orcad serves that one. */
export function electronSidecarIdentity(
  sidecar: Pick<ElectronServeBrowserProcess, 'sidecarWith'>
): RuntimeBrowserIdentity | null {
  // A temporary profile is deleted on stop, so a saved mode would never reach the next launch.
  const request = sidecar.sidecarWith(BROWSER_IDENTITY_RUNTIME_CAPABILITY, { persistent: true })
  if (!request) {
    return null
  }
  return {
    get: async () => {
      return await request('browser.identity.get', undefined)
    },
    set: async (mode, { reset }) => {
      const params = { mode, ...(reset ? { reset: true } : {}) }
      return await request('browser.identity.set', params)
    }
  }
}
