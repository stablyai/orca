// Native-side ownership table for mounted MobileWebShellScreen documents: an "Open Orca"
// connector return link routes strictly to the newest live document that claimed that source.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type {
  ConnectorLinkDeepLink,
  ConnectorLinkSource
} from '../../../../src/shared/connectors/connector-return-link-url'

export type ShellConnectorReturnOwner = {
  readonly sessionId?: string | null
  deliver: (link: ConnectorLinkDeepLink) => boolean
}

type ClaimEntry = { owner: ShellConnectorReturnOwner; seq: number }

let nextSeq = 0
// Ordered by ascending acquisition seq so the tail is always the newest active claimant for each source.
const stacks = new Map<ConnectorLinkSource, ClaimEntry[]>()
// Remembers each owner's original acquisition seq per source across temporary `ready` -> `init` reasserts.
const ownerSeqs = new WeakMap<ShellConnectorReturnOwner, Map<ConnectorLinkSource, number>>()

function rememberedSeqs(owner: ShellConnectorReturnOwner): Map<ConnectorLinkSource, number> {
  let map = ownerSeqs.get(owner)
  if (!map) {
    map = new Map()
    ownerSeqs.set(owner, map)
  }
  return map
}

function insertOrdered(stack: ClaimEntry[], entry: ClaimEntry): void {
  const index = stack.findIndex((item) => item.seq > entry.seq)
  if (index === -1) {
    stack.push(entry)
  } else {
    stack.splice(index, 0, entry)
  }
}

export function updateShellConnectorReturnClaim(
  owner: ShellConnectorReturnOwner,
  sources: readonly ConnectorLinkSource[],
  reassert = false
): void {
  const wanted = new Set(sources)
  const seqs = rememberedSeqs(owner)
  for (const [source, stack] of stacks) {
    if (!wanted.has(source)) {
      const next = stack.filter((entry) => entry.owner !== owner)
      if (next.length === 0) {
        stacks.delete(source)
      } else {
        stacks.set(source, next)
      }
      if (!reassert) {
        seqs.delete(source)
      }
    }
  }
  if (!reassert) {
    for (const source of seqs.keys()) {
      if (!wanted.has(source)) {
        seqs.delete(source)
      }
    }
  }
  for (const source of wanted) {
    let stack = stacks.get(source)
    if (!stack) {
      stack = []
      stacks.set(source, stack)
    }
    // Keep an already-active source at its original precedence so adding another source never steals it.
    if (stack.some((entry) => entry.owner === owner)) {
      continue
    }
    let seq = seqs.get(source)
    if (seq === undefined) {
      // An unremembered reassert starts at seq 0 so it restores unclaimed ownership without beating live trips.
      seq = reassert ? 0 : ++nextSeq
      if (!reassert) {
        seqs.set(source, seq)
      }
    }
    insertOrdered(stack, { owner, seq })
  }
}

export function clearShellConnectorReturnClaim(owner: ShellConnectorReturnOwner): void {
  ownerSeqs.delete(owner)
  for (const [source, stack] of stacks) {
    const next = stack.filter((entry) => entry.owner !== owner)
    if (next.length === 0) {
      stacks.delete(source)
    } else {
      stacks.set(source, next)
    }
  }
}

/** Forwards a connector return link only to the newest live document that claimed its source. */
export function forwardConnectorReturnToShell(link: ConnectorLinkDeepLink): boolean {
  const stack = stacks.get(link.source)
  const owner = stack?.[stack.length - 1]?.owner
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
  // Distinct owner per sessionId so the ending session's cleanup can never clear the new session's claims.
  const owner = useMemo<ShellConnectorReturnOwner>(
    () => ({
      sessionId,
      deliver: (link) => sendRef.current(link)
    }),
    [sessionId]
  )
  const active = enabled && sessionId !== null
  const activeRef = useRef(active)
  const ownerRef = useRef(owner)
  useLayoutEffect(() => {
    activeRef.current = active
    ownerRef.current = owner
  })

  useEffect(() => {
    if (!active) {
      clearShellConnectorReturnClaim(owner)
      return
    }
    return () => clearShellConnectorReturnClaim(owner)
  }, [active, owner])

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
