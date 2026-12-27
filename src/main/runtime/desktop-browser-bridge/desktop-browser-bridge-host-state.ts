import { BrowserError } from '../../browser/browser-error'
import {
  DESKTOP_BROWSER_BRIDGE_AMBIGUOUS_CODE,
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_MESSAGE,
  type DesktopBrowserBridgeEvent,
  type DesktopBrowserBridgeResultParams,
  type DesktopBrowserBridgeUnroutedReason
} from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import type { StagedResultChunks } from '../browser-host/commands/staged-result-chunks'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { ORCAD_WSL_HOST_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'

export type DesktopBrowserBridgeForward = {
  method: string
  params: Record<string, unknown>
  workspaceId?: string
  attachmentId?: string
  /** Files on this host the desktop may read while it answers: exactly those an upload named. */
  readablePaths?: readonly string[]
  /** Where on this host to save the download the command starts. */
  downloadPath?: string
}

export function desktopBrowserBridgeUnavailableError(): BrowserError {
  return new BrowserError(
    DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
    DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_MESSAGE
  )
}

export function settleDesktopBrowserBridgeResult(
  pending: { resolve: (value: unknown) => void; reject: (error: Error) => void },
  stagedResults: StagedResultChunks<string>,
  result: DesktopBrowserBridgeResultParams
): void {
  if (result.ok && result.stagedResultBytes !== undefined) {
    const staged = stagedResults.take(result.requestId, result.stagedResultBytes)
    if (staged.ok) {
      pending.resolve(staged.value)
    } else {
      pending.reject(
        new BrowserError(
          staged.errorCode,
          'The desktop ran the command, but its large result did not arrive complete. Try again.'
        )
      )
    }
  } else if (result.ok) {
    pending.resolve(result.result)
  } else {
    pending.reject(new BrowserError(result.error.code, result.error.message, result.error.data))
  }
}

let hostEnabled = false

/** Only managed SSH hosts serve the desktop bridge; WSL and user-started hosts use paired page hosts. */
export function isManagedDesktopBrowserBridgeHostEnv(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return Boolean(env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV]) && env[ORCAD_WSL_HOST_ENV] !== '1'
}

export function setDesktopBrowserBridgeHostEnabled(enabled: boolean): void {
  hostEnabled = enabled
}

export function isDesktopBrowserBridgeHostEnabled(): boolean {
  return hostEnabled
}

/** Keys a desktop bridge peer by device row plus installation when known (several desktops can share one row). */
export function desktopBrowserBridgePeerKey(
  pairedDeviceId: string,
  clientInstanceId?: string
): string {
  return clientInstanceId ? `${pairedDeviceId}/${clientInstanceId}` : pairedDeviceId
}

export function desktopBrowserBridgePeerMatchesDevice(
  peerKey: string,
  pairedDeviceId: string
): boolean {
  return peerKey === pairedDeviceId || peerKey.startsWith(`${pairedDeviceId}/`)
}

export function desktopBrowserBridgePeersCompatible(left: string, right: string): boolean {
  return (
    left === right ||
    (!left.includes('/') && desktopBrowserBridgePeerMatchesDevice(right, left)) ||
    (!right.includes('/') && desktopBrowserBridgePeerMatchesDevice(left, right))
  )
}

export const MAX_DESKTOP_BROWSER_BRIDGE_AFFINITIES = 2_000

export function setBoundedAffinity<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > MAX_DESKTOP_BROWSER_BRIDGE_AFFINITIES) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
}

export function getBoundedAffinity<V>(map: Map<string, V>, key: string): V | undefined {
  const value = map.get(key)
  if (value !== undefined) {
    map.delete(key)
    map.set(key, value)
  }
  return value
}

export const DESKTOP_BROWSER_BRIDGE_AMBIGUOUS_MESSAGE =
  'More than one Orca desktop is sharing its browser with this host, and this browser command is not associated with a specific desktop. Run it from an Orca terminal or chat after sending input on the intended desktop, or leave browser sharing enabled on only one desktop, then retry.'

export type DesktopBrowserBridgeAttachmentPeer = {
  peerKey: string
  declaredPeerKey?: string
  matchesInstanceId: boolean
}

export type DesktopBrowserBridgeAttachment = {
  attachmentId: string
  connectionId: string
  pairedDeviceId: string
  resolvePeer: () => DesktopBrowserBridgeAttachmentPeer
  acceptsCancel?: boolean
  enforcesExpectUrl?: boolean
  capabilities?: readonly string[]
  emit: (event: DesktopBrowserBridgeEvent) => void
}

export function createAttachmentPeerResolver(input: {
  pairedDeviceId: string
  peerKey?: string
  peerKeyMatchesInstanceId?: boolean
  resolvePeer?: () => DesktopBrowserBridgeAttachmentPeer
}): () => DesktopBrowserBridgeAttachmentPeer {
  if (input.resolvePeer) {
    return input.resolvePeer
  }
  const peer: DesktopBrowserBridgeAttachmentPeer = {
    peerKey: input.peerKey ?? input.pairedDeviceId,
    matchesInstanceId: input.peerKeyMatchesInstanceId ?? true
  }
  return () => peer
}

export function matchPinnedAttachments<T extends { pairedDeviceId: string; attachedSeq?: number }>(
  resolved: readonly ({ entry: T } & DesktopBrowserBridgeAttachmentPeer)[],
  pinnedPeer: string,
  knownInstancePeers: { has(key: string): boolean },
  unrouted: {
    latestReason(
      peerKey?: string,
      options?: { exact?: boolean }
    ): DesktopBrowserBridgeUnroutedReason | null
  },
  allowLegacyFallback = true,
  minLegacyAttachedSeq?: number
): { entry: T; peerKey: string }[] {
  const slash = pinnedPeer.indexOf('/')
  if (slash === -1) {
    return resolved.filter((item) => item.entry.pairedDeviceId === pinnedPeer)
  }
  const exact = resolved.filter(
    (item) => item.peerKey === pinnedPeer || item.declaredPeerKey === pinnedPeer
  )
  if (exact.length > 0) {
    // Entries matched on one qualified installation pin represent the same desktop across relaunch/upgrade overlap.
    return exact.map((item) => ({ entry: item.entry, peerKey: pinnedPeer }))
  }
  if (
    !allowLegacyFallback ||
    knownInstancePeers.has(pinnedPeer) ||
    unrouted.latestReason(pinnedPeer, { exact: true }) !== null
  ) {
    return []
  }
  // Older desktops attach with a per-launch random bridgeClientId; allow matching undeclared ones on the same row.
  const device = pinnedPeer.slice(0, slash)
  return resolved.filter(
    (item) =>
      !item.matchesInstanceId &&
      item.entry.pairedDeviceId === device &&
      (!item.declaredPeerKey || item.declaredPeerKey === pinnedPeer) &&
      (minLegacyAttachedSeq === undefined ||
        (item.entry.attachedSeq !== undefined && item.entry.attachedSeq > minLegacyAttachedSeq))
  )
}

export function uniqueDesktopBridgeAttachment<T>(
  resolved: readonly { entry: T; peerKey: string }[]
): T {
  const latest = resolved.at(-1)!
  if (resolved.some((item) => item.peerKey !== latest.peerKey)) {
    throw new BrowserError(
      DESKTOP_BROWSER_BRIDGE_AMBIGUOUS_CODE,
      DESKTOP_BROWSER_BRIDGE_AMBIGUOUS_MESSAGE
    )
  }
  return latest.entry
}

type UnroutedEntry = {
  reason: DesktopBrowserBridgeUnroutedReason
  peerKey?: string | (() => string)
}

/** Tracks connected, permitted desktops that withheld browser control due to This-device routing, keyed by control connectionId. */
export class DesktopBrowserBridgeUnroutedState {
  private readonly reasons = new Map<string, UnroutedEntry>()

  set(
    connectionId: string,
    reason: DesktopBrowserBridgeUnroutedReason | null,
    peerKey?: string | (() => string)
  ): void {
    this.reasons.delete(connectionId)
    if (reason !== null) {
      this.reasons.set(connectionId, { reason, ...(peerKey ? { peerKey } : {}) })
    }
  }

  latestReason(
    peerKey?: string,
    options?: { exact?: boolean }
  ): DesktopBrowserBridgeUnroutedReason | null {
    let latest: DesktopBrowserBridgeUnroutedReason | null = null
    for (const entry of this.reasons.values()) {
      if (!peerKey) {
        latest = entry.reason
        continue
      }
      const entryPeer = typeof entry.peerKey === 'function' ? entry.peerKey() : entry.peerKey
      if (
        entryPeer &&
        (options?.exact
          ? entryPeer === peerKey
          : desktopBrowserBridgePeersCompatible(entryPeer, peerKey))
      ) {
        latest = entry.reason
      }
    }
    return latest
  }
}
