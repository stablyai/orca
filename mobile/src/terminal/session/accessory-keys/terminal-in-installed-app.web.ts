import { usePageBridgeClientIfPresent } from '../../../transport/connection/client-context.web'

// The installed iOS and Android app shows sessions as this page in its WebView and hands it the
// bridge client; an ordinary browser has no bridge, so it never mounts a session.
export function useTerminalInInstalledApp(): boolean {
  return usePageBridgeClientIfPresent() !== null
}
