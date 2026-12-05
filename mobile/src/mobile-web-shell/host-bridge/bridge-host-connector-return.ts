// Per-document connector return claim and delivery guard: only a live document that actively
// claimed `link.source` (and declared `connectorReturnFrames`) receives that one-time code.
import type {
  ConnectorLinkDeepLink,
  ConnectorLinkSource
} from '../../../../src/shared/connectors/connector-return-link-url'
import { BRIDGE_CONNECTOR_RETURN_FRAME } from '../bridge/page-lifecycle/bridge-connector-return'
import type { BridgeHostMessage } from '../bridge/protocol/bridge-envelope'
import { BRIDGE_PROTOCOL_VERSION } from '../bridge/protocol/bridge-frame-fields'

export type BridgeHostConnectorReturn = {
  readonly readReady: () => void
  readonly readClaim: (sources: readonly ConnectorLinkSource[], reassert: boolean) => void
  readonly drop: () => void
  readonly send: (link: ConnectorLinkDeepLink) => boolean
  readonly retained: () => { readonly connectorReturnSources?: readonly ConnectorLinkSource[] }
}

function sameSourceSet(
  current: ReadonlySet<ConnectorLinkSource>,
  next: ReadonlySet<ConnectorLinkSource>
): boolean {
  if (current.size !== next.size) {
    return false
  }
  for (const source of current) {
    if (!next.has(source)) {
      return false
    }
  }
  return true
}

export function createBridgeHostConnectorReturn(args: {
  send: (frame: BridgeHostMessage) => void
  deliverable: () => boolean
  reads: () => boolean
  onClaim?: (sources: readonly ConnectorLinkSource[], reassert: boolean) => void
  established?: readonly ConnectorLinkSource[]
}): BridgeHostConnectorReturn {
  const claimed = new Set<ConnectorLinkSource>(args.established ?? [])

  function drop(): void {
    if (claimed.size === 0) {
      return
    }
    claimed.clear()
    args.onClaim?.([], false)
  }

  return {
    readReady: drop,
    readClaim: (sources, reassert) => {
      const next = new Set(sources)
      // Reasserting an unchanged claim (e.g. after keyboard-inset init) must not steal ownership.
      if (reassert && sameSourceSet(claimed, next)) {
        return
      }
      claimed.clear()
      for (const source of next) {
        claimed.add(source)
      }
      args.onClaim?.([...claimed], reassert)
    },
    drop,
    send: (link) => {
      if (!args.reads() || !args.deliverable() || !claimed.has(link.source)) {
        return false
      }
      args.send({
        v: BRIDGE_PROTOCOL_VERSION,
        type: BRIDGE_CONNECTOR_RETURN_FRAME,
        source: link.source,
        token: link.token
      })
      return true
    },
    retained: () => (claimed.size > 0 ? { connectorReturnSources: [...claimed] } : {})
  }
}
