import { useCallback, useSyncExternalStore } from 'react'
import { useRouter } from 'expo-router'
import { readPageComputers } from '../../mobile-web-shell/bridge/app-page/page-computers'
import type { ThreadPutAsideNotice } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-thread-put-aside'
import { servedHere } from '../../navigation/route-handoff.web'
import { usePageBridgeClientIfPresent } from '../../transport/connection/client-context.web'
import {
  announceThreadPutAside,
  latestThreadPutAside,
  onThreadPutAside,
  type PutAsideHere
} from './put-aside-notices'
import type { TellBeneath } from './put-aside-reach'

const never = (): (() => void) => () => {}

// The app sends its facts anew on every change; the same notice stays one object.
let fromApp: ThreadPutAsideNotice | null = null
function putAsideInApp(): ThreadPutAsideNotice | null {
  const next = readPageComputers()?.facts().putAside ?? null
  if (next?.at !== fromApp?.at) {
    fromApp = next
  }
  return fromApp
}

/** From this page's own sessions, or, on one of the app's pages, from the app. */
export function useLatestThreadPutAside(): PutAsideHere | null {
  const here = useSyncExternalStore(onThreadPutAside, latestThreadPutAside)
  const app = useSyncExternalStore(readPageComputers()?.onFacts ?? never, putAsideInApp)
  return app && app.at > (here?.at ?? 0) ? app : here
}

export function useTellScreenBeneath(): TellBeneath {
  const router = useRouter()
  const client = usePageBridgeClientIfPresent()
  return useCallback(
    (notice, standalone) => {
      const listHere = client !== null && servedHere(client, `/h/${notice.hostId}`)
      if (router.canGoBack() || (!standalone && listHere)) {
        announceThreadPutAside(notice)
        return true
      }
      const { hostId: _hostId, from: _from, ...thread } = notice
      // An app from before this can't show it. With no Undo to offer there, the session stays.
      return client?.notifyThreadPutAside(thread) === true
    },
    [client, router]
  )
}
