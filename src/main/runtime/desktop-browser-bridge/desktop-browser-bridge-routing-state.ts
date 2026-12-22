import { BrowserError } from '../../browser/browser-error'
import {
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
  DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE,
  desktopBrowserBridgeUnroutedMessage,
  type DesktopBrowserBridgeUnroutedReason
} from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { getActiveRpcDesktopBridgeRequester } from '../rpc/callers/active-call'
import {
  MAX_DESKTOP_BROWSER_BRIDGE_AFFINITIES,
  desktopBrowserBridgePeerMatchesDevice,
  desktopBrowserBridgePeersCompatible,
  desktopBrowserBridgeUnavailableError,
  getBoundedAffinity,
  isDesktopBrowserBridgeHostEnabled,
  matchPinnedAttachments,
  setBoundedAffinity,
  uniqueDesktopBridgeAttachment,
  type DesktopBrowserBridgeAttachmentPeer
} from './desktop-browser-bridge-host-state'

export type DesktopBrowserBridgeRoutingTarget = {
  attachmentId?: string
  peerKey?: string
  page?: string
  agentSessionId?: string
  terminalHandle?: string
}

export type DesktopBrowserBridgeRequesterKey = { kind: 'session' | 'terminal'; id: string }

export function desktopBrowserBridgePageTarget(
  method: string,
  params: Record<string, unknown>
): string | undefined {
  return method !== 'browser.tabCreate' && typeof params.page === 'string' && params.page
    ? params.page
    : undefined
}

type PageOwner = DesktopBrowserBridgeAttachmentPeer & { pairedDeviceId: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function tabIdsOf(record: unknown): string[] {
  if (!isRecord(record)) {
    return []
  }
  return [record.browserPageId, record.unifiedTabId].filter(
    (id): id is string => typeof id === 'string' && id.length > 0
  )
}

export class DesktopBrowserBridgeRoutingState {
  private readonly pageOwners = new Map<string, PageOwner>()
  private readonly requesterPeers = new Map<string, string>()
  private readonly knownInstancePeers = new Set<string>()

  noteAttachment(peer: DesktopBrowserBridgeAttachmentPeer, advertisedInstanceId = true): void {
    if (!advertisedInstanceId || !peer.matchesInstanceId || !peer.peerKey.includes('/')) {
      return
    }
    this.knownInstancePeers.delete(peer.peerKey)
    this.knownInstancePeers.add(peer.peerKey)
    if (this.knownInstancePeers.size > MAX_DESKTOP_BROWSER_BRIDGE_AFFINITIES) {
      const oldest = this.knownInstancePeers.values().next().value
      if (oldest !== undefined) {
        this.knownInstancePeers.delete(oldest)
      }
    }
  }

  setRequester(
    key: DesktopBrowserBridgeRequesterKey,
    peerKey: string,
    options?: { preserveExisting?: boolean }
  ): void {
    if (!key.id || !peerKey) {
      return
    }
    const mapKey = `${key.kind}:${key.id}`
    const existing = this.requesterPeers.get(mapKey)
    if (options?.preserveExisting && existing) {
      return
    }
    // Never let a bare device-row pin downgrade a qualified installation pin on the same row.
    if (
      !peerKey.includes('/') &&
      existing?.includes('/') &&
      desktopBrowserBridgePeerMatchesDevice(existing, peerKey)
    ) {
      return
    }
    setBoundedAffinity(this.requesterPeers, mapKey, peerKey)
  }

  inheritRequester(
    key: DesktopBrowserBridgeRequesterKey,
    from: Pick<DesktopBrowserBridgeRoutingTarget, 'agentSessionId' | 'terminalHandle'>,
    options?: { preserveExisting?: boolean }
  ): void {
    const peerKey = this.resolveRequesterPeer(from)
    if (peerKey) {
      this.setRequester(key, peerKey, options)
    }
  }

  forgetDevice(pairedDeviceId: string): void {
    for (const [key, owner] of this.pageOwners) {
      if (desktopBrowserBridgePeerMatchesDevice(owner.peerKey, pairedDeviceId)) {
        this.pageOwners.delete(key)
      }
    }
    for (const [key, owner] of this.requesterPeers) {
      if (desktopBrowserBridgePeerMatchesDevice(owner, pairedDeviceId)) {
        this.requesterPeers.delete(key)
      }
    }
    for (const peerKey of this.knownInstancePeers) {
      if (desktopBrowserBridgePeerMatchesDevice(peerKey, pairedDeviceId)) {
        this.knownInstancePeers.delete(peerKey)
      }
    }
  }

  pinnedPeerFor(target?: DesktopBrowserBridgeRoutingTarget): string | undefined {
    return this.resolveTargetPin(target ?? getActiveRpcDesktopBridgeRequester(), false).unroutedPeer
  }

  selectAttachment<
    T extends {
      attachmentId: string
      pairedDeviceId: string
      resolvePeer: () => DesktopBrowserBridgeAttachmentPeer
    }
  >(
    attachments: readonly T[],
    target: DesktopBrowserBridgeRoutingTarget | undefined,
    unrouted: {
      latestReason(
        peerKey?: string,
        options?: { exact?: boolean }
      ): DesktopBrowserBridgeUnroutedReason | null
    }
  ): T {
    if (target?.attachmentId) {
      const matched = attachments.find((entry) => entry.attachmentId === target.attachmentId)
      if (!matched) {
        throw desktopBrowserBridgeUnavailableError()
      }
      return matched
    }
    if (attachments.length === 0) {
      throw desktopBrowserBridgeUnavailableError()
    }
    const resolved = attachments.map((entry) => ({ entry, ...entry.resolvePeer() }))
    const { pageOwner, pinnedPeer, unroutedPeer, allowLegacyFallback } = this.resolveTargetPin(
      target,
      true
    )
    if (pinnedPeer) {
      const matching = matchPinnedAttachments(
        resolved,
        pinnedPeer,
        this.knownInstancePeers,
        unrouted,
        allowLegacyFallback
      )
      if (matching.length > 0) {
        return uniqueDesktopBridgeAttachment(matching)
      }
      const reason = unrouted.latestReason(unroutedPeer)
      if (reason) {
        throw new BrowserError(
          DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE,
          desktopBrowserBridgeUnroutedMessage(reason)
        )
      }
      throw new BrowserError(
        DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
        pageOwner
          ? 'The Orca desktop that owns this browser tab is not sharing its browser with this host. Reconnect that desktop or leave browser sharing enabled on it, then retry.'
          : 'The Orca desktop that started this session is not sharing its browser with this host. Reconnect that desktop, or send input from the desktop you want to use, then retry.'
      )
    }
    return uniqueDesktopBridgeAttachment(resolved)
  }

  observePageOwnership(
    attachment: { pairedDeviceId: string; resolvePeer: () => DesktopBrowserBridgeAttachmentPeer },
    method: string,
    params: Record<string, unknown>,
    result: unknown
  ): void {
    const owner: PageOwner = {
      ...attachment.resolvePeer(),
      pairedDeviceId: attachment.pairedDeviceId
    }
    const requestedPage = typeof params.page === 'string' && params.page ? params.page : undefined
    if (method === 'browser.tabClose') {
      if (!isRecord(result) || result.closed !== false) {
        for (const id of [requestedPage, ...tabIdsOf(result)]) {
          if (id) {
            this.pageOwners.delete(id)
          }
        }
      }
      return
    }
    // The desktop strips params.page on tabCreate, so only record page ids it actually returns.
    const targetPage = desktopBrowserBridgePageTarget(method, params)
    if (targetPage) {
      setBoundedAffinity(this.pageOwners, targetPage, owner)
    }
    if (!isRecord(result)) {
      return
    }
    const records: unknown[] = [
      result,
      result.tab,
      ...(method === 'browser.tabList' && Array.isArray(result.tabs) ? result.tabs : [])
    ]
    for (const id of records.flatMap(tabIdsOf)) {
      setBoundedAffinity(this.pageOwners, id, owner)
    }
  }

  private resolveTargetPin(
    target: DesktopBrowserBridgeRoutingTarget | undefined,
    rejectConflict: boolean
  ): {
    pageOwner?: PageOwner
    pinnedPeer?: string
    unroutedPeer?: string
    allowLegacyFallback: boolean
  } {
    const pageOwner = target?.page ? getBoundedAffinity(this.pageOwners, target.page) : undefined
    const requesterPeer = target?.peerKey ?? this.resolveRequesterPeer(target)
    if (pageOwner && requesterPeer) {
      const compatible = pageOwner.matchesInstanceId
        ? desktopBrowserBridgePeersCompatible(pageOwner.peerKey, requesterPeer)
        : pageOwner.declaredPeerKey
          ? desktopBrowserBridgePeersCompatible(pageOwner.declaredPeerKey, requesterPeer)
          : desktopBrowserBridgePeerMatchesDevice(requesterPeer, pageOwner.pairedDeviceId) &&
            !this.knownInstancePeers.has(requesterPeer)
      if (!compatible) {
        // A session that moved to another desktop must not silently reach back into an old tab on the first desktop.
        if (rejectConflict) {
          throw new BrowserError(
            DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
            'This browser tab belongs to a different Orca desktop than the one driving this session. Open a new tab on this desktop or run from the desktop that owns the tab.'
          )
        }
        return {
          pageOwner,
          pinnedPeer: pageOwner.peerKey,
          unroutedPeer: pageOwner.matchesInstanceId
            ? pageOwner.peerKey
            : (pageOwner.declaredPeerKey ?? pageOwner.peerKey),
          allowLegacyFallback: false
        }
      }
      const pinnedPeer =
        !pageOwner.matchesInstanceId || pageOwner.peerKey.includes('/')
          ? pageOwner.peerKey
          : requesterPeer
      const unroutedPeer = pageOwner.matchesInstanceId
        ? pinnedPeer
        : (pageOwner.declaredPeerKey ??
          (requesterPeer.includes('/') ? requesterPeer : pageOwner.peerKey))
      return { pageOwner, pinnedPeer, unroutedPeer, allowLegacyFallback: false }
    }
    const pinnedPeer = pageOwner?.peerKey ?? requesterPeer
    const unroutedPeer =
      pageOwner && !pageOwner.matchesInstanceId
        ? (pageOwner.declaredPeerKey ?? pageOwner.peerKey)
        : pinnedPeer
    return { pageOwner, pinnedPeer, unroutedPeer, allowLegacyFallback: !pageOwner }
  }

  private resolveRequesterPeer(
    target?: Pick<DesktopBrowserBridgeRoutingTarget, 'agentSessionId' | 'terminalHandle'>
  ): string | undefined {
    return (
      (target?.agentSessionId
        ? getBoundedAffinity(this.requesterPeers, `session:${target.agentSessionId}`)
        : undefined) ??
      (target?.terminalHandle
        ? getBoundedAffinity(this.requesterPeers, `terminal:${target.terminalHandle}`)
        : undefined)
    )
  }
}

const routingStates = new WeakMap<object, DesktopBrowserBridgeRoutingState>()

export function peekDesktopBrowserBridgeRoutingState(runtime: {
  getRuntimeId(): string
}): DesktopBrowserBridgeRoutingState | undefined {
  return routingStates.get(runtime)
}

export function getDesktopBrowserBridgeRoutingState(runtime: {
  getRuntimeId(): string
}): DesktopBrowserBridgeRoutingState {
  let state = routingStates.get(runtime)
  if (!state) {
    state = new DesktopBrowserBridgeRoutingState()
    routingStates.set(runtime, state)
  }
  return state
}

export function forgetDesktopBrowserBridgeDevice(
  runtime: { getRuntimeId(): string },
  pairedDeviceId: string
): void {
  if (isDesktopBrowserBridgeHostEnabled() && pairedDeviceId) {
    routingStates.get(runtime)?.forgetDevice(pairedDeviceId)
  }
}
