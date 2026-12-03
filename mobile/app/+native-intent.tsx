import { isConnectorReturnLink } from '../src/bots/connectors/connector-return-link'
import { isIncomingShareUrl } from '../src/share/incoming-share'

// A connect trip's "Open Orca" link returns to the screen that waits on it (use-pairing-links), and a
// share's marker link is read by useIncomingShareIntake; neither names a route.
export function redirectSystemPath({ path }: { path: string | null }): string | null {
  return path !== null && (isConnectorReturnLink(path) || isIncomingShareUrl(path)) ? null : path
}
