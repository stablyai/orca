// "Open Orca"'s orca://<source>/link from a sign-in this phone opened in its own browser: it goes only to
// the trip waiting on it here, which hands it to its own host to redeem; with none waiting it is dropped.
import {
  parseConnectorLinkUrl,
  type ConnectorLinkSource
} from '../../../../src/shared/bot-deep-link'

// Held outside React: the link arrives through the app's link router, not the trip's screen.
const waiting = new Map<ConnectorLinkSource, (token: string) => void>()

/** The newest trip per source takes the next link, once; the returned stop leaves a newer one be. */
export function awaitConnectorReturn(
  source: ConnectorLinkSource,
  take: (token: string) => void
): () => void {
  waiting.set(source, take)
  return () => {
    if (waiting.get(source) === take) {
      waiting.delete(source)
    }
  }
}

/** True for a connector link, which is then handed on (or dropped) and never routed. */
export function takeConnectorReturn(url: string): boolean {
  const link = parseConnectorLinkUrl(url)
  if (!link) {
    return false
  }
  const take = waiting.get(link.source)
  waiting.delete(link.source)
  take?.(link.token)
  return true
}

/** Whether expo-router should leave this URL alone: the trip's own screen stays where it is. */
export const isConnectorReturnLink = (url: string): boolean => parseConnectorLinkUrl(url) !== null
