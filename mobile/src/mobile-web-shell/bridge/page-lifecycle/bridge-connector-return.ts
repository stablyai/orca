/**
 * Shell <-> page connector return link protocol:
 * - Page -> shell (`connectorReturnClaim` notify, behind `connectorReturn` grant): whole-state list
 *   of connector sources this document is currently waiting on, so the native app routes an
 *   "Open Orca" deep link strictly to the originating document that started the trip.
 * - Shell -> page (`connectorReturn` frame, gated by `ready.connectorReturnFrames`): one parsed
 *   `orca://<source>/link?t=<token>` forwarded to the claiming document.
 */
import * as z from 'zod'
import {
  CONNECTOR_CONNECT_SOURCES,
  CONNECTOR_LINK_TOKEN_PATTERN,
  type ConnectorLinkDeepLink,
  type ConnectorLinkSource
} from '../../../../../src/shared/connectors/connector-return-link-url'

export const BRIDGE_CONNECTOR_RETURN_FRAME = 'connectorReturn'
export const BRIDGE_CONNECTOR_RETURN_CLAIM_NOTIFY = 'connectorReturnClaim'

export const BridgeConnectorReturnSourceSchema = z.enum(CONNECTOR_CONNECT_SOURCES)

export const BRIDGE_CONNECTOR_RETURN_FRAME_FIELDS = {
  type: z.literal(BRIDGE_CONNECTOR_RETURN_FRAME),
  source: BridgeConnectorReturnSourceSchema,
  token: z.string().regex(CONNECTOR_LINK_TOKEN_PATTERN)
} as const

export const BRIDGE_CONNECTOR_RETURN_CLAIM_NOTIFY_FIELDS = {
  type: z.literal('notify'),
  name: z.literal(BRIDGE_CONNECTOR_RETURN_CLAIM_NOTIFY),
  sources: z.array(BridgeConnectorReturnSourceSchema).max(CONNECTOR_CONNECT_SOURCES.length),
  // True when re-sending held claims after repeated `init`; never steals ownership from a newer claimant.
  reassert: z.literal(true).optional()
} as const

const listeners = new Set<(link: ConnectorLinkDeepLink) => void>()
const waitStartListeners = new Set<() => void>()
let waitingCheck: (() => boolean) | null = null

/** Page side: runs `listener` each time the shell forwards a connector return link. */
export function onPageConnectorReturn(listener: (link: ConnectorLinkDeepLink) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function emitPageConnectorReturn(link: ConnectorLinkDeepLink): void {
  for (const listener of listeners) {
    listener(link)
  }
}

/** Page side: tells app-resume swap safety when a phone-browser sign-in is waiting or redeeming. */
export function publishPageConnectorReturnWaiting(isWaiting: () => boolean): () => void {
  waitingCheck = isWaiting
  return () => {
    if (waitingCheck === isWaiting) {
      waitingCheck = null
    }
  }
}

export function isPageConnectorReturnWaiting(): boolean {
  return waitingCheck?.() === true
}

/** Page side: fires when a phone-browser trip starts waiting or redeeming, to withdraw a safe swap hold. */
export function onPageConnectorReturnWaitStart(listener: () => void): () => void {
  waitStartListeners.add(listener)
  return () => waitStartListeners.delete(listener)
}

export function emitPageConnectorReturnWaitStart(): void {
  for (const listener of waitStartListeners) {
    listener()
  }
}

export type PageConnectorReturnClaims = {
  set: (sources: readonly ConnectorLinkSource[]) => void
  reassert: () => void
  clear: () => void
}

/** Holds the page's current claimed sources so repeated `init` reasserts them and `close` clears them. */
export function createPageConnectorReturnClaims(
  publish: (sources: readonly ConnectorLinkSource[], reassert?: boolean) => void
): PageConnectorReturnClaims {
  let claimed: readonly ConnectorLinkSource[] = []
  return {
    set: (sources) => {
      claimed = [...sources]
      publish(claimed)
    },
    reassert: () => {
      if (claimed.length > 0) {
        publish(claimed, true)
      }
    },
    clear: () => {
      claimed = []
    }
  }
}
