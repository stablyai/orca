import { BrowserError } from '../../browser/browser-error'
import {
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
  DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE,
  desktopBrowserBridgeUnroutedMessage,
  type DesktopBrowserBridgeUnroutedReason
} from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import {
  desktopBrowserBridgePeerMatchesDevice,
  desktopBrowserBridgePeersCompatible,
  desktopBrowserBridgeUnavailableError,
  matchPinnedAttachments,
  uniqueDesktopBridgeAttachment,
  type DesktopBrowserBridgeAttachmentPeer
} from './desktop-browser-bridge-host-state'

export type DesktopBrowserBridgePageOwner = DesktopBrowserBridgeAttachmentPeer & {
  pairedDeviceId: string
  /** Set when a legacy attachment detaches so relaunch fallback never selects an already-seen sibling. */
  detachedAtSeq?: number
}

export type DesktopBrowserBridgeResolvedPin = {
  pageOwner?: DesktopBrowserBridgePageOwner
  pinnedPeer?: string
  fallbackDeclaredPeer?: string
  fallbackRequesterPeer?: string
  unroutedPeer?: string
  allowLegacyFallback: boolean
  minLegacyAttachedSeq?: number
}

export function resolveDesktopBrowserBridgePin(
  pageOwner: DesktopBrowserBridgePageOwner | undefined,
  requesterPeer: string | undefined,
  knownInstancePeers: ReadonlyMap<string, number>,
  rejectConflict: boolean
): DesktopBrowserBridgeResolvedPin {
  const declaredOwnerPeer =
    pageOwner && !pageOwner.matchesInstanceId ? pageOwner.declaredPeerKey : undefined
  const detachedLegacySeq =
    pageOwner && !pageOwner.matchesInstanceId ? pageOwner.detachedAtSeq : undefined
  const minLegacyAttachedSeq = !declaredOwnerPeer ? detachedLegacySeq : undefined
  const allowLegacyPageFallback = minLegacyAttachedSeq !== undefined
  if (pageOwner && requesterPeer) {
    const knownRequesterSeq = knownInstancePeers.get(requesterPeer)
    const requesterKnownBeforeDetach =
      knownRequesterSeq !== undefined &&
      (detachedLegacySeq === undefined || knownRequesterSeq <= detachedLegacySeq)
    const compatible = pageOwner.matchesInstanceId
      ? desktopBrowserBridgePeersCompatible(pageOwner.peerKey, requesterPeer)
      : declaredOwnerPeer
        ? desktopBrowserBridgePeersCompatible(declaredOwnerPeer, requesterPeer)
        : desktopBrowserBridgePeerMatchesDevice(requesterPeer, pageOwner.pairedDeviceId) &&
          !requesterKnownBeforeDetach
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
        fallbackDeclaredPeer: declaredOwnerPeer,
        unroutedPeer: declaredOwnerPeer ?? pageOwner.peerKey,
        allowLegacyFallback: false
      }
    }
    const pinnedPeer =
      !pageOwner.matchesInstanceId || pageOwner.peerKey.includes('/')
        ? pageOwner.peerKey
        : requesterPeer
    const unroutedPeer = pageOwner.matchesInstanceId
      ? pinnedPeer
      : (declaredOwnerPeer ?? (requesterPeer.includes('/') ? requesterPeer : pageOwner.peerKey))
    const fallbackRequesterPeer =
      allowLegacyPageFallback && requesterPeer.includes('/') ? requesterPeer : undefined
    return {
      pageOwner,
      pinnedPeer,
      fallbackDeclaredPeer: declaredOwnerPeer,
      fallbackRequesterPeer,
      unroutedPeer,
      allowLegacyFallback: allowLegacyPageFallback,
      minLegacyAttachedSeq
    }
  }
  const pinnedPeer = pageOwner?.peerKey ?? requesterPeer
  const unroutedPeer = declaredOwnerPeer ?? pinnedPeer
  return {
    pageOwner,
    pinnedPeer,
    fallbackDeclaredPeer: declaredOwnerPeer,
    unroutedPeer,
    allowLegacyFallback: !pageOwner || allowLegacyPageFallback,
    minLegacyAttachedSeq
  }
}

export function selectDesktopBrowserBridgeAttachment<
  T extends {
    attachmentId: string
    pairedDeviceId: string
    attachedSeq?: number
    resolvePeer: () => DesktopBrowserBridgeAttachmentPeer
  }
>(
  attachments: readonly T[],
  attachmentId: string | undefined,
  pin: DesktopBrowserBridgeResolvedPin,
  knownInstancePeers: ReadonlyMap<string, number>,
  unrouted: {
    latestReason(
      peerKey?: string,
      options?: { exact?: boolean }
    ): DesktopBrowserBridgeUnroutedReason | null
  }
): T {
  if (attachmentId) {
    const matched = attachments.find((entry) => entry.attachmentId === attachmentId)
    if (!matched) {
      throw desktopBrowserBridgeUnavailableError()
    }
    return matched
  }
  if (attachments.length === 0) {
    throw desktopBrowserBridgeUnavailableError()
  }
  const resolved = attachments.map((entry) => ({ entry, ...entry.resolvePeer() }))
  const {
    pageOwner,
    pinnedPeer,
    fallbackDeclaredPeer,
    fallbackRequesterPeer,
    unroutedPeer,
    allowLegacyFallback,
    minLegacyAttachedSeq
  } = pin
  if (pinnedPeer) {
    const primaryMatching = matchPinnedAttachments(
      resolved,
      pinnedPeer,
      knownInstancePeers,
      unrouted,
      minLegacyAttachedSeq === undefined ? allowLegacyFallback : false
    )
    if (primaryMatching.length > 0) {
      return uniqueDesktopBridgeAttachment(primaryMatching)
    }
    if (fallbackDeclaredPeer) {
      const declaredMatching = matchPinnedAttachments(
        resolved,
        fallbackDeclaredPeer,
        knownInstancePeers,
        unrouted,
        false
      )
      if (declaredMatching.length > 0) {
        return uniqueDesktopBridgeAttachment(declaredMatching)
      }
    }
    const detachedLegacyUnroutedTarget = fallbackRequesterPeer
      ? unroutedPeer
      : pageOwner?.pairedDeviceId
    const canFallbackDetachedLegacy =
      minLegacyAttachedSeq !== undefined &&
      allowLegacyFallback &&
      unrouted.latestReason(detachedLegacyUnroutedTarget) === null
    if (canFallbackDetachedLegacy && fallbackRequesterPeer) {
      const freshResolved = resolved.filter(
        (item) =>
          item.entry.attachedSeq !== undefined && item.entry.attachedSeq > minLegacyAttachedSeq
      )
      const requesterMatching = matchPinnedAttachments(
        freshResolved,
        fallbackRequesterPeer,
        knownInstancePeers,
        unrouted,
        false
      )
      if (requesterMatching.length > 0) {
        return uniqueDesktopBridgeAttachment(requesterMatching)
      }
    }
    if (canFallbackDetachedLegacy) {
      const legacyMatching = matchPinnedAttachments(
        resolved,
        pinnedPeer,
        knownInstancePeers,
        unrouted,
        true,
        minLegacyAttachedSeq
      )
      if (legacyMatching.length > 0) {
        return uniqueDesktopBridgeAttachment(legacyMatching)
      }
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
