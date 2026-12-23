// "Open Orca"'s orca://<source>/link from a sign-in this phone opened in its own browser: it goes only to
// the trip waiting on it here, which hands it to its own host to redeem; with none waiting it is dropped.
import {
  parseConnectorLinkUrl,
  type ConnectorLinkDeepLink,
  type ConnectorLinkSource
} from '../../../../src/shared/connectors/connector-return-link-url'

// Held outside React: the link arrives through the app's link router, not the trip's screen.
const waiting = new Map<ConnectorLinkSource, (token: string) => void>()
// Off until a shell forwards the link: it lands in the native app, never in the session page that waits on it.
let reachesWaitingTrip = false
let redeeming = 0
let publishClaim: ((sources: readonly ConnectorLinkSource[]) => void) | null = null
let notifyWaitStart: (() => void) | null = null

function notifyClaimChanged(): void {
  publishClaim?.([...waiting.keys()])
}

/** Set by a shell that hands "Open Orca"'s link to the page whose trip waits on it. */
export function publishConnectorReturnReach(reaches: boolean): void {
  reachesWaitingTrip = reaches
}

/** Registers the page-to-shell claim publisher so the native app routes links only to this waiting document. */
export function publishConnectorReturnClaimPublisher(
  publisher: ((sources: readonly ConnectorLinkSource[]) => void) | null
): () => void {
  publishClaim = publisher
  if (waiting.size > 0) {
    notifyClaimChanged()
  }
  return () => {
    if (publishClaim === publisher) {
      publishClaim = null
    }
  }
}

/** Registers a callback fired when a phone-browser trip starts waiting or redeeming. */
export function publishConnectorReturnWaitStart(notify: (() => void) | null): () => void {
  notifyWaitStart = notify
  return () => {
    if (notifyWaitStart === notify) {
      notifyWaitStart = null
    }
  }
}

/** Whether a trip waiting here can receive its link at all; without it, a sign-in can't move here. */
export const connectorReturnReachesTrip = (): boolean => reachesWaitingTrip

/** Whether any phone-browser trip on this page is waiting for its "Open Orca" return link or redeeming it. */
export const hasWaitingConnectorReturn = (): boolean => waiting.size > 0 || redeeming > 0

/** Holds swap-safety protection for an in-flight redeem even if the return-link timer expires mid-request. */
export function beginConnectorReturnRedeem(): () => void {
  redeeming += 1
  notifyWaitStart?.()
  let done = false
  return () => {
    if (!done) {
      done = true
      redeeming -= 1
    }
  }
}

/** The newest trip per source takes incoming links until its returned stop runs (which leaves a newer one be). */
export function awaitConnectorReturn(
  source: ConnectorLinkSource,
  take: (token: string) => void
): () => void {
  waiting.set(source, take)
  notifyWaitStart?.()
  notifyClaimChanged()
  return () => {
    if (waiting.get(source) === take) {
      waiting.delete(source)
      notifyClaimChanged()
    }
  }
}

/** Hands one parsed connector return link to the waiting trip for its source; true if one took it. */
export function deliverConnectorReturn(link: ConnectorLinkDeepLink): boolean {
  const take = waiting.get(link.source)
  if (!take) {
    return false
  }
  take(link.token)
  return true
}

/** True for a connector link, which is then handed on (or dropped) and never routed. */
export function takeConnectorReturn(url: string): boolean {
  const link = parseConnectorLinkUrl(url)
  if (!link) {
    return false
  }
  deliverConnectorReturn(link)
  return true
}

/** Whether expo-router should leave this URL alone: the trip's own screen stays where it is. */
export const isConnectorReturnLink = (url: string): boolean => parseConnectorLinkUrl(url) !== null
