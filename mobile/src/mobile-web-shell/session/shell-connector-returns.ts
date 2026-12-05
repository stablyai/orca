// Native-side ownership table for mounted MobileWebShellScreen documents: an "Open Orca"
// connector return link routes strictly to the document that claimed that source, never by focus.
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import type {
  ConnectorLinkDeepLink,
  ConnectorLinkSource
} from '../../../../src/shared/connectors/connector-return-link-url'

export type ShellConnectorReturnOwner = {
  deliver: (link: ConnectorLinkDeepLink) => boolean
}

const owners = new Map<ConnectorLinkSource, ShellConnectorReturnOwner>()

export function updateShellConnectorReturnClaim(
  owner: ShellConnectorReturnOwner,
  sources: readonly ConnectorLinkSource[],
  reassert = false
): void {
  const wanted = new Set(sources)
  for (const [source, current] of owners) {
    if (current === owner && !wanted.has(source)) {
      owners.delete(source)
    }
  }
  for (const source of wanted) {
    // A reassertion after init/reconnect restores unclaimed ownership without stealing a newer trip.
    if (reassert && owners.has(source)) {
      continue
    }
    owners.set(source, owner)
  }
}

export function clearShellConnectorReturnClaim(owner: ShellConnectorReturnOwner): void {
  for (const [source, current] of owners) {
    if (current === owner) {
      owners.delete(source)
    }
  }
}

/** Forwards a connector return link only to the document that actively claimed its source. */
export function forwardConnectorReturnToShell(link: ConnectorLinkDeepLink): boolean {
  const owner = owners.get(link.source)
  return owner !== undefined && owner.deliver(link)
}

export function useShellConnectorReturnOwner(
  enabled: boolean,
  sessionId: string | null
): {
  reportClaim: (sources: readonly ConnectorLinkSource[], reassert?: boolean) => void
  bindSend: (send: (link: ConnectorLinkDeepLink) => boolean) => void
} {
  const sendRef = useRef<(link: ConnectorLinkDeepLink) => boolean>(() => false)
  const ownerRef = useRef<ShellConnectorReturnOwner>({
    deliver: (link) => sendRef.current(link)
  })
  const active = enabled && sessionId !== null
  const activeRef = useRef(active)
  useLayoutEffect(() => {
    activeRef.current = active
  })

  // Release any sources claimed by a retired session or unmounted screen.
  useEffect(() => {
    const owner = ownerRef.current
    if (!active) {
      clearShellConnectorReturnClaim(owner)
      return
    }
    return () => clearShellConnectorReturnClaim(owner)
  }, [active, sessionId])

  const reportClaim = useCallback((sources: readonly ConnectorLinkSource[], reassert = false) => {
    if (!activeRef.current) {
      clearShellConnectorReturnClaim(ownerRef.current)
      return
    }
    updateShellConnectorReturnClaim(ownerRef.current, sources, reassert)
  }, [])

  const bindSend = useCallback((send: (link: ConnectorLinkDeepLink) => boolean) => {
    sendRef.current = send
  }, [])

  return { reportClaim, bindSend }
}
