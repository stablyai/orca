import { BRIDGE_PROTOCOL_VERSION } from '../bridge/protocol/bridge-frame-fields'
import type { ConnectorLinkSource } from '../../../../src/shared/connectors/connector-return-link-url'
import type { BridgeHostMessage } from '../bridge/protocol/bridge-envelope'
import { BRIDGE_BACK_FRAME } from '../bridge/page-lifecycle/bridge-page-back'

// Carry Back state across client-driven host rebuilds: the page remains mounted and is never told to claim again.
export type BridgeSessionBack = {
  readonly claimed: boolean
  /** The negotiated storage keys the page's `ready` named; absent for a page that named none. */
  readonly storageKeys?: readonly string[]
  readonly storageWriteId?: number
  /** The page's `ready` said it reads `connectionPath` frames. */
  readonly connectionPathFrames?: true
  /** The page's `ready` said it reads `appInactive` frames. */
  readonly appInactiveFrames?: true
  /** The page's `ready` said it answers `appResumed` frames. */
  readonly appResumedFrames?: true
  readonly botItemLinks?: true
  readonly relayedGroupRooms?: true
  readonly workspacePeerRoutes?: true
  /** The page's `ready` said it reads `connectorReturn` frames. */
  readonly connectorReturnFrames?: true
  /** The page's `ready` said it filters relayed hosts by per-relay runtimeId. */
  readonly directPairingRuntimeIds?: true
  /** Connector sources the live document claimed before a client-driven host rebuild. */
  readonly connectorReturnSources?: readonly ConnectorLinkSource[]
  readonly terminalKeyRailClaim?: { readonly inputOwner?: string }
}

// Drop claims when their document ends to avoid swallowing Back on an unrelated page. Host disposal alone transfers the session’s read state without reporting a dropped claim.
export type BridgeHostBack = {
  readonly readReady: () => void
  readonly readClaim: (claimed: boolean) => void
  // False leaves the press to native navigation.
  readonly send: () => boolean
  readonly drop: () => void
  readonly read: () => BridgeSessionBack
}

export function createBridgeHostBack(args: {
  send: (frame: BridgeHostMessage) => void
  deliverable: () => boolean
  onClaim: (claimed: boolean) => void
  // Seed only when rebuilding an established session; a newly opened session has no prior claim.
  established?: BridgeSessionBack
}): BridgeHostBack {
  // Seed silently because the screen never saw the live claim end.
  let claimed = args.established?.claimed ?? false

  function drop(): void {
    if (!claimed) {
      return
    }
    claimed = false
    args.onClaim(false)
  }

  return {
    readReady: drop,
    readClaim: (next) => {
      if (next === claimed) {
        return
      }
      claimed = next
      args.onClaim(next)
    },
    send: () => {
      if (!args.deliverable()) {
        return false
      }
      args.send({ v: BRIDGE_PROTOCOL_VERSION, type: BRIDGE_BACK_FRAME })
      return true
    },
    drop,
    read: () => ({ claimed })
  }
}
