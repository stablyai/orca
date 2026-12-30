import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { useLocalSearchParams } from 'expo-router'
import type { BridgeInitRoute } from '../mobile-web-shell/bridge/protocol/bridge-init-route'
import { shellScreenRouteKey } from '../mobile-web-shell/routing/shell-screen-route'
import { firstParam } from '../navigation/route-param-reader'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import { mobileSessionPathname } from './mobile-session-route'
import { SESSION_PANE_INTENT_PARAM } from './session-pane-intent'

// The document's last claimed shell request. A tap keeps its intent through every echo and acknowledgement.
let claimedRequest: string | null = null

function shellRequestOf(route: BridgeInitRoute): string {
  const intent = route.params?.[SESSION_PANE_INTENT_PARAM]
  return intent ? `intent:${intent}` : `route:${shellScreenRouteKey(route)}`
}

const SessionShellRequestContext = createContext(false)

/** True on the one session screen that holds the shell route's requests. */
export function useOwnsShellRequest(): boolean {
  return useContext(SessionShellRequestContext)
}

/** A shell request is consumed once: by the first session screen at its pathname to mount while it
 *  is unclaimed, or by the screens it is delivered to. Every other screen reads only its URL. */
export function SessionShellRequestScope({ children }: { children: ReactNode }) {
  const client = usePageBridgeClient()
  const search = useLocalSearchParams<Record<string, string | string[]>>()
  const [request] = useState(() => {
    const route = client.getShellSession()?.route
    const pathname = mobileSessionPathname(firstParam(search.hostId), firstParam(search.worktreeId))
    if (!route || route.pathname !== pathname) {
      return null
    }
    const next = shellRequestOf(route)
    return next === claimedRequest ? null : next
  })
  // Claim on commit, so a render React discards claims nothing. A delivered route is claimed too,
  // so a screen mounted later reads its own URL.
  useEffect(() => {
    if (request !== null) {
      claimedRequest = request
    }
    return client.onRouteUpdate((route) => {
      if (route) {
        claimedRequest = shellRequestOf(route)
      }
    })
  }, [client, request])
  return (
    <SessionShellRequestContext.Provider value={request !== null}>
      {children}
    </SessionShellRequestContext.Provider>
  )
}
