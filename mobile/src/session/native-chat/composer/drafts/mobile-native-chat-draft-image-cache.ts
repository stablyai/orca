import {
  localImageCacheOwnerKeyFromScope,
  mobileLocalImageCache
} from '../../../../files/attachments/mobile-local-image-cache'
import {
  readMobileNativeChatInFlightSendsByScope,
  savedMobileNativeChatImages
} from '../delivery/mobile-native-chat-in-flight-sends'
import type { PendingNativeChatImage } from '../attachments/mobile-native-chat-image-attachment'
import type {
  MobileNativeChatInFlightSend,
  MobileNativeChatSavedImage
} from './mobile-native-chat-saved-drafts'
import {
  mobileNativeChatOfflineSendScopes,
  readMobileNativeChatOfflineSends
} from '../delivery/mobile-native-chat-offline-sends'
import {
  mobileNativeChatDraftInputScopes,
  readMobileNativeChatDraftInputs
} from './mobile-native-chat-draft-inputs'
import { isMobileNativeChatDraftRowLoaded } from './mobile-native-chat-draft-persistence'

// What ties the phone's image cache to chat drafts: which copies are still held, and dropping a
// closed tab's.

type CachedImage = { readonly scope: string; readonly cacheId: string }

function cacheIdsIn(images: readonly { readonly cacheId?: string }[], into: Set<string>): void {
  for (const { cacheId } of images) {
    if (cacheId) {
      into.add(cacheId)
    }
  }
}

mobileLocalImageCache.setHostHooks({
  getActiveCacheIds: (ownerKey) => {
    const active = new Set<string>()
    const owns = (scope: string) => localImageCacheOwnerKeyFromScope(scope) === ownerKey
    for (const scope of mobileNativeChatDraftInputScopes().filter(owns)) {
      cacheIdsIn(readMobileNativeChatDraftInputs(scope).images, active)
    }
    for (const [scope, sends] of readMobileNativeChatInFlightSendsByScope()) {
      if (owns(scope)) {
        sends.forEach((send) => cacheIdsIn(send.images, active))
      }
    }
    for (const scope of mobileNativeChatOfflineSendScopes().filter(owns)) {
      readMobileNativeChatOfflineSends(scope).forEach((send) => cacheIdsIn(send.images, active))
    }
    return active
  },
  isOwnerLoaded: isMobileNativeChatDraftRowLoaded
})

/** The cached copies behind these tabs' composer chips, read before the tabs go. */
export function cachedDraftImages(scopes: readonly string[]): CachedImage[] {
  return scopes.flatMap((scope) =>
    readMobileNativeChatDraftInputs(scope).images.flatMap(({ cacheId }) =>
      cacheId ? [{ scope, cacheId }] : []
    )
  )
}

/** The cached copies behind a worktree's tabs that are not among `tabIds`, read before they go. */
export function cachedRetiredTabImages(
  hostId: string,
  worktreeId: string,
  tabIds: readonly string[]
): CachedImage[] {
  const prefix = `${hostId}\0${worktreeId}\0`
  const kept = new Set(tabIds.map((tabId) => `${prefix}${tabId}`))
  return cachedDraftImages(
    mobileNativeChatDraftInputScopes().filter(
      (scope) => scope.startsWith(prefix) && !kept.has(scope)
    )
  )
}

/** A draft's images as saved, less those an in-flight send carries (known by path or cached copy). */
export function savedDraftImages(
  images: readonly PendingNativeChatImage[],
  inFlight: readonly MobileNativeChatInFlightSend[]
): MobileNativeChatSavedImage[] {
  const sending = new Set<string | undefined>()
  for (const send of inFlight) {
    send.images.forEach(({ path, cacheId }) => sending.add(path).add(cacheId))
    send.files.forEach(({ path }) => sending.add(path))
  }
  sending.delete('')
  sending.delete(undefined)
  return savedMobileNativeChatImages(images).filter(
    ({ path, cacheId }) => !sending.has(path) && !sending.has(cacheId)
  )
}

/** Drops those copies once nothing else holds them. */
export function discardCachedDraftImages(images: readonly CachedImage[]): void {
  for (const { scope, cacheId } of images) {
    void mobileLocalImageCache.remove(cacheId, localImageCacheOwnerKeyFromScope(scope))
  }
}
