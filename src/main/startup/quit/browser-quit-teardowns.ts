import type { BrowserHub } from '../../browser/hub/browser-hub-loader'
import { mainProcessState as state } from '../main-process-state'
import type { NamedQuitTeardown } from './quit-teardown-deadline'

export function retireBrowsers(hub: Promise<BrowserHub> | null): NamedQuitTeardown[] {
  if (!hub) {
    return []
  }
  return [
    {
      name: 'browser',
      promise: hub.then(async () => {
        // Headless owners retire before the per-session children they share with the agent bridge.
        await state.core.runtime?.getOffscreenBrowserBackend()?.destroyAll?.()
        await state.core.runtime?.getAgentBrowserBridge()?.destroyAllSessions()
      })
    },
    {
      name: 'browser-session-cookies',
      promise: hub.then(async () => {
        const { flushBrowserSessionCookiesOnQuit } =
          await import('../../browser/cookies/session-restore/browser-session-cookie-restore')
        await flushBrowserSessionCookiesOnQuit()
      })
    },
    {
      name: 'browser-route-startup',
      promise: hub.then((browser) => browser.whenBrowserRoutePartitionsReady())
    },
    {
      name: 'local-ssh-browser-routes',
      promise: hub.then(async () => {
        const { closeAllLocalSshBrowserRoutes } =
          await import('../../browser/routing/local-host-partitions/local-ssh-browser-route')
        await closeAllLocalSshBrowserRoutes()
      })
    }
  ]
}
