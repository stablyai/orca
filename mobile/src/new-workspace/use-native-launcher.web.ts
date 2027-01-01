import { useCallback } from 'react'
import { BRIDGE_NATIVE_LAUNCHER_GRANT } from '../mobile-web-shell/bridge/protocol/bridge-frame-fields'
import { forgetLastPush, repeatsLastPush } from '../navigation/repeated-push'
import { usePageBridgeClient } from '../transport/connection/client-context.web'

// A create sent from the page is lost track of when the page closes, so the app's launcher takes it.
export function useNativeLauncher(_router: unknown): (hostId: string) => boolean {
  const client = usePageBridgeClient()
  return useCallback(
    (hostId) => {
      if (!client.getShellSession()?.grants.native.includes(BRIDGE_NATIVE_LAUNCHER_GRANT)) {
        return false
      }
      const href = `/h/${encodeURIComponent(hostId)}/new-workspace`
      if (repeatsLastPush(href) || client.notifyNavigate(href, false)) {
        return true
      }
      forgetLastPush()
      return false
    },
    [client]
  )
}
