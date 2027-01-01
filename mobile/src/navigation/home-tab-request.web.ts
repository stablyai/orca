import { useCallback, useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import { BRIDGE_HOME_TAB_GRANT } from '../mobile-web-shell/bridge/protocol/bridge-frame-fields'
import { usePageBridgeClientIfPresent } from '../transport/connection/client-context.web'
import { homeTabHref } from './home-tab-href'
import type { HomeTabRequest } from './home-tab-request'
import { useRouteHandoff } from './route-handoff.web'

// The app sends its facts anew on every change; the same request stays one object.
let kept: HomeTabRequest | null = null
let heardAt: number | null = null
// The app hears of it a moment later, and until then goes on naming it.
let endedAt: number | null = null
function requested(): HomeTabRequest | null {
  const next = readPageComputers()?.facts().homeTab ?? null
  if (next !== null && next.at !== heardAt) {
    heardAt = next.at
    kept = next
  }
  return kept?.at === endedAt ? null : kept
}

/** Home shows it, so it is not asked again. */
export function endHomeTabRequest(at: number): void {
  endedAt = at
  void readPageComputers()
    ?.act({ action: 'home-tab-shown', at })
    .catch(() => undefined)
}

const asks = createListenerSet()
function subscribe(listener: () => void): () => void {
  const stopFacts = readPageComputers()?.onFacts(listener)
  const stopAsks = asks.subscribe(listener)
  return () => {
    stopFacts?.()
    stopAsks()
  }
}

export function useHomeTabRequest(): HomeTabRequest | null {
  return useSyncExternalStore(subscribe, requested)
}

/** Goes back to Home, on this tab where the app can say which. */
export function useOpenHomeTab(): (tab: string) => void {
  const router = useRouteHandoff()
  const client = usePageBridgeClientIfPresent()
  return useCallback(
    (tab) => {
      // A screen beside Home shares its page, so Home needs no word from the app.
      if (readPageComputers() !== null) {
        kept = { tab, at: Date.now() }
        asks.notify()
        router.dismissTo('/')
        return
      }
      const held = client?.getShellSession()?.grants.native ?? []
      router.dismissTo(held.includes(BRIDGE_HOME_TAB_GRANT) ? homeTabHref(tab) : '/')
    },
    [client, router]
  )
}
