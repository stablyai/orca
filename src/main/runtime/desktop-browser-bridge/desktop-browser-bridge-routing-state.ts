import { BrowserError } from '../../browser/browser-error'
import {
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
  DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE,
  desktopBrowserBridgeUnroutedMessage,
  type DesktopBrowserBridgeUnroutedReason
} from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { getActiveRpcDesktopBridgeRequester } from '../rpc/callers/active-call'
import {
  desktopBrowserBridgePeerMatchesDevice,
  desktopBrowserBridgePeersCompatible,
  desktopBrowserBridgeUnavailableError,
  isDesktopBrowserBridgeHostEnabled,
  matchPinnedAttachments,
  uniqueDesktopBridgeAttachment,
  type DesktopBrowserBridgeAttachmentPeer
} from './desktop-browser-bridge-host-state'
export {
  activeRpcDesktopBridgeRequester,
  desktopBrowserBridgeRequesterPeerKey
} from './desktop-browser-bridge-host-state'

const MAX_TRACKED_AFFINITIES = 2_000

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

function setBoundedAffinity(map: Map<string, string>, key: string, peerKey: string): void {
  map.delete(key)
  map.set(key, peerKey)
  if (map.size > MAX_TRACKED_AFFINITIES) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
}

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
  private readonly pageOwners = new Map<string, string>()
  private readonly requesterPeers = new Map<string, string>()
  private readonly knownInstancePeers = new Set<string>()

  noteAttachment(peer: DesktopBrowserBridgeAttachmentPeer, advertisedInstanceId = true): void {
    if (!advertisedInstanceId || !peer.matchesInstanceId || !peer.peerKey.includes('/')) {
      return
    }
    this.knownInstancePeers.delete(peer.peerKey)
    this.knownInstancePeers.add(peer.peerKey)
    if (this.knownInstancePeers.size > MAX_TRACKED_AFFINITIES) {
      const oldest = this.knownInstancePeers.values().next().value
      if (oldest !== undefined) {
        this.knownInstancePeers.delete(oldest)
      }
    }
  }

  setRequester(key: DesktopBrowserBridgeRequesterKey, peerKey: string): void {
    if (!key.id || !peerKey) {
      return
    }
    const mapKey = `${key.kind}:${key.id}`
    const existing = this.requesterPeers.get(mapKey)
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
    from: Pick<DesktopBrowserBridgeRoutingTarget, 'agentSessionId' | 'terminalHandle'>
  ): void {
    const peerKey = this.resolveRequesterPeer(from)
    if (peerKey) {
      this.setRequester(key, peerKey)
    }
  }

  forgetDevice(pairedDeviceId: string): void {
    for (const map of [this.pageOwners, this.requesterPeers]) {
      for (const [key, owner] of map) {
        if (desktopBrowserBridgePeerMatchesDevice(owner, pairedDeviceId)) {
          map.delete(key)
        }
      }
    }
    for (const peerKey of this.knownInstancePeers) {
      if (desktopBrowserBridgePeerMatchesDevice(peerKey, pairedDeviceId)) {
        this.knownInstancePeers.delete(peerKey)
      }
    }
  }

  pinnedPeerFor(target?: DesktopBrowserBridgeRoutingTarget): string | undefined {
    return this.resolveTargetPin(target ?? getActiveRpcDesktopBridgeRequester(), false).pinnedPeer
  }

  selectAttachment<
    T extends {
      attachmentId: string
      pairedDeviceId: string
      resolvePeer: () => { peerKey: string; matchesInstanceId: boolean }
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
    const { pageOwner, pinnedPeer } = this.resolveTargetPin(target, true)
    if (pinnedPeer) {
      const matching = matchPinnedAttachments(
        resolved,
        pinnedPeer,
        this.knownInstancePeers,
        unrouted
      )
      if (matching.length > 0) {
        return uniqueDesktopBridgeAttachment(matching)
      }
      const reason = unrouted.latestReason(pinnedPeer)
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
    const peer = attachment.resolvePeer()
    const owner = peer.matchesInstanceId ? peer.peerKey : attachment.pairedDeviceId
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
  ): { pageOwner?: string; pinnedPeer?: string } {
    const pageOwner = target?.page ? this.pageOwners.get(target.page) : undefined
    const requesterPeer = target?.peerKey ?? this.resolveRequesterPeer(target)
    if (pageOwner && requesterPeer) {
      if (!desktopBrowserBridgePeersCompatible(pageOwner, requesterPeer)) {
        // A session that moved to another desktop must not silently reach back into an old tab on the first desktop.
        if (rejectConflict) {
          throw new BrowserError(
            DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
            'This browser tab belongs to a different Orca desktop than the one driving this session. Open a new tab on this desktop or run from the desktop that owns the tab.'
          )
        }
        return { pageOwner, pinnedPeer: pageOwner }
      }
      return { pageOwner, pinnedPeer: pageOwner.includes('/') ? pageOwner : requesterPeer }
    }
    return { pageOwner, pinnedPeer: pageOwner ?? requesterPeer }
  }

  private resolveRequesterPeer(
    target?: Pick<DesktopBrowserBridgeRoutingTarget, 'agentSessionId' | 'terminalHandle'>
  ): string | undefined {
    return (
      (target?.agentSessionId
        ? this.requesterPeers.get(`session:${target.agentSessionId}`)
        : undefined) ??
      (target?.terminalHandle
        ? this.requesterPeers.get(`terminal:${target.terminalHandle}`)
        : undefined)
    )
  }
}

const routingStates = new WeakMap<object, DesktopBrowserBridgeRoutingState>()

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

export function noteDesktopBrowserBridgeRequesterFromActiveCall(
  runtime: { getRuntimeId(): string },
  key: DesktopBrowserBridgeRequesterKey,
  fallbackParentTerminalHandle?: string
): void {
  if (!isDesktopBrowserBridgeHostEnabled() || !key.id) {
    return
  }
  const active = getActiveRpcDesktopBridgeRequester()
  if (active?.peerKey) {
    getDesktopBrowserBridgeRoutingState(runtime).setRequester(key, active.peerKey)
    return
  }
  const terminalHandle = active?.terminalHandle ?? fallbackParentTerminalHandle
  if (active?.agentSessionId || terminalHandle) {
    routingStates
      .get(runtime)
      ?.inheritRequester(key, { agentSessionId: active?.agentSessionId, terminalHandle })
  }
}

export function noteDesktopBrowserBridgeInputRequester(
  runtime: { getRuntimeId(): string },
  key: DesktopBrowserBridgeRequesterKey,
  peerKey: string | undefined
): void {
  if (isDesktopBrowserBridgeHostEnabled() && peerKey) {
    getDesktopBrowserBridgeRoutingState(runtime).setRequester(key, peerKey)
  }
}

export function forgetDesktopBrowserBridgeDevice(
  runtime: { getRuntimeId(): string },
  pairedDeviceId: string
): void {
  if (isDesktopBrowserBridgeHostEnabled() && pairedDeviceId) {
    routingStates.get(runtime)?.forgetDevice(pairedDeviceId)
  }
}
