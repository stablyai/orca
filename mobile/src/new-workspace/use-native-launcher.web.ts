import { useCallback } from 'react'
import { BRIDGE_NATIVE_LAUNCHER_GRANT } from '../mobile-web-shell/bridge/protocol/bridge-frame-fields'
import { usePageBridgeClient } from '../transport/connection/client-context.web'

// A create sent from the page is lost track of when the page closes, so the app's launcher takes it.
export function useNativeLauncher(_router: unknown): (hostId: string) => boolean {
  const client = usePageBridgeClient()
  return useCallback(
    (hostId) =>
      client.getShellSession()?.grants.native.includes(BRIDGE_NATIVE_LAUNCHER_GRANT) === true &&
      client.notifyNavigate(`/h/${encodeURIComponent(hostId)}/new-workspace`, false),
    [client]
  )
}
