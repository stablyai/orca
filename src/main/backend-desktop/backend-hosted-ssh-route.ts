import { once } from 'node:events'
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
    async closeGuests(sessions) {
      const affected = new Set(sessions)
      const guests = webContents
        .getAllWebContents()
        .filter((guest) => !guest.isDestroyed() && affected.has(guest.session))
      await Promise.all(
        guests.map(async (guest) => {
          closeRouteGuest(guest)
          if (!guest.isDestroyed()) {
            await once(guest, 'destroyed', { signal: AbortSignal.timeout(5000) })
          }
        })
      )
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
