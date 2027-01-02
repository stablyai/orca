import { setAgentBrowserUseEnabledResolver } from '../browser/browser-team-policy'
import { collectSavedBrowserStartupState } from '../browser/sessions/saved-browser-tab-sessions'
import { areActiveTeamCapabilitiesKnown } from '../orca-profiles/cloud-auth/active-team-capabilities'
import type { Store } from '../persistence/loading-store/store'
import { setRuntimeBrowserCommandsFactory } from '../runtime/browser/installation/runtime-browser-commands-factory'
import type { BackendServiceCleanup } from './service-composition'

export type DesktopBackendBrowserHostHandle = {
  bindStore(store: Pick<Store, 'getSettings'>): void
}

/**
 * Ensures the desktop backend never runs a headless/server browser provider and enforces
 * the user's Agent Browser Use setting fail-closed until the profile Store and team rules are known.
 */
export function prepareDesktopBackendBrowserHost(
  registerCleanup: (cleanup: BackendServiceCleanup) => void
): DesktopBackendBrowserHostHandle {
  setRuntimeBrowserCommandsFactory(null)
  setAgentBrowserUseEnabledResolver(() => false)
  registerCleanup(() => setAgentBrowserUseEnabledResolver(null))
  registerCleanup(() => setRuntimeBrowserCommandsFactory(null))
  return {
    bindStore(store) {
      setAgentBrowserUseEnabledResolver(
        () =>
          areActiveTeamCapabilitiesKnown() && store.getSettings().agentBrowserUseEnabled === true
      )
    }
  }
}

export { collectSavedBrowserStartupState as collectBackendBrowserStartupState }
