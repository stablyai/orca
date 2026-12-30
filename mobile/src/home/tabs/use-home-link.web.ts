import { useEffect } from 'react'
import type { BridgeInitRoute } from '../../mobile-web-shell/bridge/protocol/bridge-init-route'
import { usePageBridgeClient } from '../../transport/connection/client-context.web'
import { HOME_LINK_ROUTE_PARAM, type OpenHomeLink } from './home-link'
import { isHomeTabId } from './home-tabs'

let opened = 0

/** Calls `open` once for each link the app hands this page, at its start or while it is up. */
export function useHomeLink(open: OpenHomeLink): void {
  const client = usePageBridgeClient()
  useEffect(() => {
    const receive = (route: BridgeInitRoute | null): void => {
      const params = route?.params ?? {}
      const count = Number(params[HOME_LINK_ROUTE_PARAM] ?? 0)
      if (count > opened && isHomeTabId(params.tab)) {
        opened = count
        open(params.tab, params.host ?? null)
      }
    }
    receive(client.getShellSession()?.route ?? null)
    return client.onRouteUpdate(receive)
  }, [client, open])
}
