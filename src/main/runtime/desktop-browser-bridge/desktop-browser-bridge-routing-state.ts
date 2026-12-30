import type { DesktopBrowserBridgeUnroutedReason } from '#shared/browser/client-hosting/desktop-browser-bridge-protocol'
import type { RuntimeKey } from '../construction/runtime-key'
import { getActiveRpcDesktopBridgeRequester } from '../rpc/callers/active-call'
import {
  desktopBrowserBridgePeerMatchesDevice,
  getBoundedAffinity,
  isDesktopBrowserBridgeHostEnabled,
  setBoundedAffinity,
  type DesktopBrowserBridgeAttachmentPeer
} from './desktop-browser-bridge-host-state'
import {
  resolveDesktopBrowserBridgePin,
  selectDesktopBrowserBridgeAttachment,
  type DesktopBrowserBridgePageOwner
} from './desktop-browser-bridge-pin-selection'
import { isPlainRecord } from '#shared/validation/plain-record'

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

function tabIdsOf(record: unknown): string[] {
  if (!isPlainRecord(record)) {
    return []
  }
  return [record.browserPageId, record.unifiedTabId].filter(
    (id): id is string => typeof id === 'string' && id.length > 0
  )
}

export class DesktopBrowserBridgeRoutingState {
  private readonly pageOwners = new Map<string, DesktopBrowserBridgePageOwner>()
  private readonly requesterPeers = new Map<string, string>()
  private readonly knownInstancePeers = new Map<string, number>()
  private readonly legacyPeerFirstSeenSeq = new Map<string, number>()
  private attachmentSeq = 0

  noteAttachment(peer: DesktopBrowserBridgeAttachmentPeer, advertisedInstanceId = true): number {
    const seq = ++this.attachmentSeq
    if (!peer.matchesInstanceId) {
      const existing = getBoundedAffinity(this.legacyPeerFirstSeenSeq, peer.peerKey)
      if (existing !== undefined) {
        // Same-launch reconnect: clear stale detach stamps so post-detach desktops cannot claim live pages.
        for (const [key, owner] of this.pageOwners) {
          if (
            !owner.matchesInstanceId &&
            owner.peerKey === peer.peerKey &&
            owner.detachedAtSeq !== undefined
          ) {
            const { detachedAtSeq: _cleared, ...live } = owner
            this.pageOwners.set(key, live)
          }
        }
        return existing
      }
      setBoundedAffinity(this.legacyPeerFirstSeenSeq, peer.peerKey, seq)
      return seq
    }
    if (!advertisedInstanceId || !peer.peerKey.includes('/')) {
      return seq
    }
    const existing = getBoundedAffinity(this.knownInstancePeers, peer.peerKey)
    if (existing !== undefined) {
      return existing
    }
    setBoundedAffinity(this.knownInstancePeers, peer.peerKey, seq)
    return seq
  }

  noteDetach(peer: DesktopBrowserBridgeAttachmentPeer, stillAttached = false): void {
    if (peer.matchesInstanceId) {
      return
    }
    const detachedAtSeq = stillAttached ? undefined : ++this.attachmentSeq
    if (!peer.declaredPeerKey && detachedAtSeq === undefined) {
      return
    }
    for (const [key, owner] of this.pageOwners) {
      if (owner.matchesInstanceId || owner.peerKey !== peer.peerKey) {
        continue
      }
      this.pageOwners.set(key, {
        ...owner,
        ...(peer.declaredPeerKey ? { declaredPeerKey: peer.declaredPeerKey } : {}),
        ...(detachedAtSeq !== undefined ? { detachedAtSeq } : {})
      })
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
    for (const peerKey of this.knownInstancePeers.keys()) {
      if (desktopBrowserBridgePeerMatchesDevice(peerKey, pairedDeviceId)) {
        this.knownInstancePeers.delete(peerKey)
      }
    }
    for (const peerKey of this.legacyPeerFirstSeenSeq.keys()) {
      if (desktopBrowserBridgePeerMatchesDevice(peerKey, pairedDeviceId)) {
        this.legacyPeerFirstSeenSeq.delete(peerKey)
      }
    }
  }

  pinnedPeerFor(target?: DesktopBrowserBridgeRoutingTarget): string | undefined {
    const effective: DesktopBrowserBridgeRoutingTarget | undefined =
      target ?? getActiveRpcDesktopBridgeRequester()
    return resolveDesktopBrowserBridgePin(
      effective?.page ? getBoundedAffinity(this.pageOwners, effective.page) : undefined,
      effective?.peerKey ?? this.resolveRequesterPeer(effective),
      this.knownInstancePeers,
      false
    ).unroutedPeer
  }

  selectAttachment<
    T extends {
      attachmentId: string
      pairedDeviceId: string
      attachedSeq?: number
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
    const pin = resolveDesktopBrowserBridgePin(
      target?.page ? getBoundedAffinity(this.pageOwners, target.page) : undefined,
      target?.peerKey ?? this.resolveRequesterPeer(target),
      this.knownInstancePeers,
      true
    )
    return selectDesktopBrowserBridgeAttachment(
      attachments,
      target?.attachmentId,
      pin,
      this.knownInstancePeers,
      unrouted
    )
  }

  observePageOwnership(
    attachment: { pairedDeviceId: string; resolvePeer: () => DesktopBrowserBridgeAttachmentPeer },
    method: string,
    params: Record<string, unknown>,
    result: unknown
  ): void {
    const owner: DesktopBrowserBridgePageOwner = {
      ...attachment.resolvePeer(),
      pairedDeviceId: attachment.pairedDeviceId
    }
    const requestedPage = typeof params.page === 'string' && params.page ? params.page : undefined
    if (method === 'browser.tabCloseBatch') {
      if (Array.isArray(params.pages) && isPlainRecord(result) && Array.isArray(result.results)) {
        const requested = new Set(params.pages)
        for (const row of result.results) {
          if (
            isPlainRecord(row) &&
            row.closed === true &&
            typeof row.page === 'string' &&
            requested.has(row.page)
          ) {
            this.pageOwners.delete(row.page)
          }
        }
      }
      return
    }
    if (method === 'browser.tabClose') {
      if (!isPlainRecord(result) || result.closed !== false) {
        for (const id of [requestedPage, ...tabIdsOf(result)]) {
          if (id) {
            this.pageOwners.delete(id)
          }
        }
      }
      return
    }
    const recordOwner = (id: string): void => {
      const existing = this.pageOwners.get(id)
      const preservedDeclared =
        !owner.matchesInstanceId &&
        !owner.declaredPeerKey &&
        existing &&
        !existing.matchesInstanceId &&
        existing.peerKey === owner.peerKey &&
        existing.declaredPeerKey
          ? existing.declaredPeerKey
          : undefined
      setBoundedAffinity(
        this.pageOwners,
        id,
        preservedDeclared ? { ...owner, declaredPeerKey: preservedDeclared } : owner
      )
    }
    // The desktop strips params.page on tabCreate, so only record page ids it actually returns.
    const targetPage = desktopBrowserBridgePageTarget(method, params)
    if (targetPage) {
      recordOwner(targetPage)
    }
    if (!isPlainRecord(result)) {
      return
    }
    const records: unknown[] = [
      result,
      result.tab,
      ...(method === 'browser.tabList' && Array.isArray(result.tabs) ? result.tabs : [])
    ]
    for (const id of records.flatMap(tabIdsOf)) {
      recordOwner(id)
    }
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

const routingStates = new WeakMap<RuntimeKey, DesktopBrowserBridgeRoutingState>()

export function peekDesktopBrowserBridgeRoutingState(
  runtime: RuntimeKey
): DesktopBrowserBridgeRoutingState | undefined {
  return routingStates.get(runtime)
}

export function getDesktopBrowserBridgeRoutingState(
  runtime: RuntimeKey
): DesktopBrowserBridgeRoutingState {
  let state = routingStates.get(runtime)
  if (!state) {
    state = new DesktopBrowserBridgeRoutingState()
    routingStates.set(runtime, state)
  }
  return state
}

export function forgetDesktopBrowserBridgeDevice(
  runtime: RuntimeKey,
  pairedDeviceId: string
): void {
  if (isDesktopBrowserBridgeHostEnabled() && pairedDeviceId) {
    routingStates.get(runtime)?.forgetDevice(pairedDeviceId)
  }
}
