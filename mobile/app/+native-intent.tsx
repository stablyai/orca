// A connect trip's "Open Orca" link returns to the screen that waits on it (use-pairing-links), not a route.
import { isConnectorReturnLink } from '../src/bots/connectors/connector-return-link'

export function redirectSystemPath({ path }: { path: string | null }): string | null {
  return path !== null && isConnectorReturnLink(path) ? null : path
}
