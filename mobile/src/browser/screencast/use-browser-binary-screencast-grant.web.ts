import { BRIDGE_SCREENCAST_FRAME_URL_GRANT } from '../../mobile-web-shell/bridge/screencast/bridge-screencast-frame-url'
import { usePageBridgeClient } from '../../transport/connection/client-context.web'

import { BRIDGE_SCREENCAST_BINARY_GRANT } from '../../mobile-web-shell/bridge/screencast/bridge-screencast-grant'

// Read session init grants once at render (entry waits for init; grants are immutable).
// Missing encoder grant means stream-error UI; never send wantsBinary to older shell that cannot deliver frames.
export function useBrowserBinaryScreencastGrant(): boolean {
  const client = usePageBridgeClient()
  return client.getShellSession()?.grants.native.includes(BRIDGE_SCREENCAST_BINARY_GRANT) === true
}

export function useBrowserScreencastFrameUrlGrant(): boolean {
  const session = usePageBridgeClient().getShellSession()
  return session?.grants.native.includes(BRIDGE_SCREENCAST_FRAME_URL_GRANT) === true
}
