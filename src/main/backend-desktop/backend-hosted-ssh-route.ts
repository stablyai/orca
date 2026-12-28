import { webContents } from 'electron'
import { closeRouteGuest } from '../browser/routing/guest-authority/browser-route-guest-guard'
import {
  setBrowserSshTargets,
  type BrowserSshTargets
} from '../browser/routing/local-host-partitions/local-ssh-browser-targets'
import {
  setHostedSshBrowserRouteFactory,
  type HostedSshBrowserRoute
} from '../browser/routing/local-host-partitions/local-ssh-browser-route'
import { hostedRoute } from './backend-hosted-browser'
import { hostedSshRoutes } from './backend-hosted-browser-control'

type ClearStorage = (targetId: string) => Promise<void>

export function installHostedSshBrowserRoutes(targets: BrowserSshTargets, clear: ClearStorage) {
  setBrowserSshTargets(targets)
  setHostedSshBrowserRouteFactory((targetId) => hostedSshBrowserRoute(targetId, clear))
  return () => {
    setHostedSshBrowserRouteFactory(undefined)
    setBrowserSshTargets(undefined)
  }
}

function hostedSshBrowserRoute(targetId: string, clear: ClearStorage): HostedSshBrowserRoute {
  const route = hostedRoute({ op: 'sshRoute', targetId }, () => {}, 'own-computer', {
    gone() {
      void clear(targetId).catch((error) =>
        console.warn('[browser] Failed to clear removed SSH storage', error)
      )
    },
    closeGuests(sessions) {
      const affected = new Set(sessions)
      for (const guest of webContents.getAllWebContents()) {
        if (!guest.isDestroyed() && affected.has(guest.session)) {
          closeRouteGuest(guest)
          if (!guest.isDestroyed()) {
            throw new Error('Browser guest still open')
          }
        }
      }
    }
  })
  const restart = () => void route.start().catch(() => {})
  hostedSshRoutes.add(restart)
  return {
    async listen() {
      await route.start()
      return {
        host: '127.0.0.1',
        get port() {
          return route.port()
        },
        bindSession: route.bindSession
      }
    },
    resume: route.resume,
    probeForwarding: route.probeForwarding,
    async close() {
      hostedSshRoutes.delete(restart)
      await route.close()
    }
  }
}
