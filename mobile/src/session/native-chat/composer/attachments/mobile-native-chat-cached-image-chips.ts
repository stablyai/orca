import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import { translate } from '../../../../i18n/mobile-i18n'
import { saveMobileClipboardImageAsTempFile } from '../../../../files/attachments/mobile-clipboard-image'
import { mobileLocalImageCache } from '../../../../files/attachments/mobile-local-image-cache'
import type { PickedMobileImage } from '../../../../platform/media-picking/media-picker-contract'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  type MobileNativeChatDraftDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import {
  readMobileNativeChatOfflineSends,
  updateMobileNativeChatOfflineSendImages,
  type MobileNativeChatOfflineSend
} from '../delivery/mobile-native-chat-offline-sends'
import {
  uploadCachedNativeChatImage,
  type PendingNativeChatImage
} from './mobile-native-chat-image-attachment'

// A tab composer's picks live on the phone first and reach the host when it can take them.

type ShowToast = (message: string, durationMs?: number) => void

// Why: a reconnect that blinks back must not flash a spinner on every waiting chip.
const WAITING_SPINNER_DELAY_MS = 300

export const uploadFailedMessage = (): string =>
  translate('chat.useImageUpload.uploadFailed', 'Upload failed. Tap to retry.')
export const imageExpiredMessage = (): string =>
  translate('chat.useImageUpload.imageExpired', 'Image expired.')

export type CachedChipUploadDeps = {
  readonly client: RpcClient
  readonly getConnectionId: () => Promise<string | null>
  /** Connected with a chat that can take a picture now. */
  readonly isReady: () => boolean
  readonly showToast: ShowToast
}

export class LocalImageCacheRefusal extends Error {
  constructor(readonly reason: 'over-budget' | 'too-large' | 'invalid') {
    super(reason)
  }
}

export function localImageCacheRefusalMessage(refusal: LocalImageCacheRefusal): string {
  return refusal.reason === 'over-budget'
    ? translate('chat.useImageUpload.cacheFull', 'Cache full. Remove an image first.')
    : refusal.reason === 'too-large'
      ? translate('chat.useImageUpload.tooLargeOffline', 'Image too large to save offline.')
      : translate('chat.useImageUpload.attachFailed', 'Attach failed')
}

const readCache = async (cacheId: string) => mobileLocalImageCache.read(cacheId)

/** Keeps each fitted pick on the phone; one the cache can't take uploads directly while online. */
export function createCachedImageStore(args: {
  readonly ownerKey: string
  readonly client: RpcClient | null
  readonly canUploadNow: () => boolean
  readonly getConnectionId: () => Promise<string | null>
}) {
  // The fitted bytes of chips about to upload, so their first attempt skips reading the cache back.
  const inHand = new Map<string, string>()
  const storeImage = async (
    image: PickedMobileImage
  ): Promise<Omit<PendingNativeChatImage, 'id'>> => {
    const previewUri = image.thumbnailUri || image.uri || ''
    const saved = await mobileLocalImageCache.save({
      ownerKey: args.ownerKey,
      base64: image.base64,
      mime: image.mime ?? 'image/png',
      thumbnailUri: image.thumbnailUri ?? ''
    })
    const uploadNow = args.canUploadNow()
    if (saved.ok) {
      if (uploadNow) {
        inHand.set(saved.cacheId, image.base64)
      }
      const { cacheId, durable } = saved
      const uploadState = uploadNow ? 'uploading' : 'waiting'
      return { path: '', previewUri, cacheId, durable, uploadState }
    }
    if (!args.client || !uploadNow) {
      throw new LocalImageCacheRefusal(saved.reason)
    }
    const connectionId = await args.getConnectionId()
    const path = await saveMobileClipboardImageAsTempFile(args.client, image.base64, {
      connectionId
    })
    return { path, previewUri }
  }
  const takeInHand = (cacheId: string): string | undefined => {
    const base64 = inHand.get(cacheId)
    inHand.delete(cacheId)
    return base64
  }
  // A pick cancelled, or left without a slot, after it was kept: nothing references the copy.
  const discardStored = ({ cacheId }: Omit<PendingNativeChatImage, 'id'>): void => {
    if (cacheId) {
      inHand.delete(cacheId)
      void mobileLocalImageCache.remove(cacheId, args.ownerKey)
    }
  }
  return { storeImage, takeInHand, discardStored }
}

function patchChip(
  destination: MobileNativeChatDraftDestination,
  id: string,
  patch: Partial<Pick<PendingNativeChatImage, 'path' | 'previewUri' | 'uploadState'>>
): void {
  const chip = readMobileNativeChatDraftInputs(destination.scope).images.find(
    (image) => image.id === id
  )
  const differs = <T>(next: T | undefined, current: T) => next !== undefined && next !== current
  const changed =
    chip !== undefined &&
    (differs(patch.path, chip.path) ||
      differs(patch.previewUri, chip.previewUri) ||
      differs(patch.uploadState, chip.uploadState))
  if (changed) {
    updateMobileNativeChatDraftInputs(destination, (inputs) => ({
      ...inputs,
      images: inputs.images.map((image) => (image.id === id ? { ...image, ...patch } : image))
    }))
  }
}

// One upload at a time per scope, each chip in line at most once.
const chipUploadTails = new Map<string, Promise<void>>()
const chipsInLine = new Set<string>()

/** Queues a chip's upload behind its scope's others; `base64` is the pick's bytes still in hand. */
export function enqueueCachedChipUpload(
  destination: MobileNativeChatDraftDestination,
  id: string,
  deps: CachedChipUploadDeps,
  options: { readonly base64?: string; readonly manual?: boolean } = {}
): void {
  if (chipsInLine.has(id)) {
    return
  }
  chipsInLine.add(id)
  const scope = destination.scope
  const run = (chipUploadTails.get(scope) ?? Promise.resolve())
    .then(() => uploadChip(destination, id, deps, options))
    .finally(() => {
      chipsInLine.delete(id)
      if (chipUploadTails.get(scope) === run) {
        chipUploadTails.delete(scope)
      }
    })
  chipUploadTails.set(scope, run)
}

async function uploadChip(
  destination: MobileNativeChatDraftDestination,
  id: string,
  deps: CachedChipUploadDeps,
  options: { readonly base64?: string; readonly manual?: boolean }
): Promise<void> {
  const chip = readMobileNativeChatDraftInputs(destination.scope).images.find(
    (image) => image.id === id
  )
  if (!destination.active || !chip?.cacheId || chip.path) {
    return
  }
  if (!deps.isReady()) {
    patchChip(destination, id, { uploadState: 'waiting' })
    return
  }
  const showSpinner = (): void => patchChip(destination, id, { uploadState: 'uploading' })
  const delayed = chip.uploadState === 'waiting' && !options.manual
  const spinner = delayed ? setTimeout(showSpinner, WAITING_SPINNER_DELAY_MS) : undefined
  if (!delayed) {
    showSpinner()
  }
  const result = await uploadCachedNativeChatImage(chip.cacheId, {
    client: deps.client,
    getConnectionId: deps.getConnectionId,
    isConnected: deps.isReady,
    readCache,
    canContinue: () => destination.active,
    ...(options.base64 === undefined ? {} : { base64: options.base64 })
  })
  clearTimeout(spinner)
  if (result.status === 'uploaded') {
    patchChip(destination, id, { path: result.path, uploadState: 'uploaded' })
  } else if (result.status === 'waiting') {
    patchChip(destination, id, { uploadState: 'waiting' })
  } else if (result.status === 'missing') {
    patchChip(destination, id, { uploadState: 'missing' })
    deps.showToast(imageExpiredMessage(), 1500)
  } else {
    // A failing host or a locked store: retried on a tap or the next reconnect, never in a loop.
    patchChip(destination, id, { uploadState: 'failed' })
    deps.showToast(uploadFailedMessage(), 1500)
  }
}

/** Adds a just-cached chip to its draft and starts its upload when the chat can take it. */
export function publishCachedChip(
  destination: MobileNativeChatDraftDestination,
  image: Omit<PendingNativeChatImage, 'id'>,
  deps: CachedChipUploadDeps | null,
  base64: string | undefined
): void {
  const id = createUuidV4()
  updateMobileNativeChatDraftInputs(destination, (inputs) => ({
    ...inputs,
    images: [...inputs.images, { ...image, id }]
  }))
  if (deps) {
    enqueueCachedChipUpload(destination, id, deps, base64 === undefined ? {} : { base64 })
  }
}

/** A failed chip's tap: uploads now, or waits for the chat to come back. */
export function retryCachedChip(scope: string, id: string, deps: CachedChipUploadDeps | null) {
  const destination = mobileNativeChatDraftDestination(scope)
  if (deps) {
    enqueueCachedChipUpload(destination, id, deps, { manual: true })
  } else {
    patchChip(destination, id, { uploadState: 'waiting' })
  }
}

// Chips whose thumbnail was already read back, so a re-render never reads it twice.
const thumbnailReads = new Set<string>()

/** A restored chip lost its page-memory thumbnail; reads it back, or marks a vanished copy expired. */
export function readBackCachedChipThumbnails(
  scope: string,
  images: readonly PendingNativeChatImage[]
): void {
  for (const { id, cacheId, previewUri, path } of images) {
    if (!cacheId || previewUri || thumbnailReads.has(id)) {
      continue
    }
    thumbnailReads.add(id)
    void mobileLocalImageCache.readManifest(cacheId).then((read) => {
      if (read.status === 'unavailable') {
        thumbnailReads.delete(id)
      } else if (read.status === 'ok') {
        patchChip(mobileNativeChatDraftDestination(scope), id, {
          previewUri: read.manifest.thumbnailUri
        })
      } else if (!path) {
        patchChip(mobileNativeChatDraftDestination(scope), id, { uploadState: 'missing' })
      }
    })
  }
}

/**
 * Uploads a queued message's phone-only images before its send opens a budget or a terminal
 * lock, saving each resolved path at once so a later failure keeps it.
 */
export async function uploadQueuedNativeChatImages(
  target: string,
  queued: MobileNativeChatOfflineSend,
  deps: CachedChipUploadDeps
): Promise<'ready' | 'failed' | 'missing-image'> {
  const destination = mobileNativeChatDraftDestination(target)
  const live = () => readMobileNativeChatOfflineSends(target).find((send) => send.id === queued.id)
  const patch = (id: string, change: Partial<PendingNativeChatImage>): void => {
    const entry = live()
    if (entry) {
      const images = entry.images.map((image) =>
        image.id === id ? { ...image, ...change } : image
      )
      updateMobileNativeChatOfflineSendImages(target, queued.id, images)
    }
  }
  for (const image of queued.images) {
    if (image.path) {
      continue
    }
    if (!image.cacheId || image.uploadState === 'missing') {
      patch(image.id, { uploadState: 'missing' })
      return 'missing-image'
    }
    const result = await uploadCachedNativeChatImage(image.cacheId, {
      client: deps.client,
      getConnectionId: deps.getConnectionId,
      isConnected: deps.isReady,
      readCache,
      retry: false
    })
    // Deleted, or its tab closed, while uploading: nothing may go out for it.
    if (!live() || !destination.active) {
      return 'failed'
    }
    if (result.status === 'missing') {
      patch(image.id, { uploadState: 'missing' })
      return 'missing-image'
    }
    if (result.status !== 'uploaded') {
      return 'failed'
    }
    patch(image.id, { path: result.path, uploadState: 'uploaded' })
  }
  return 'ready'
}
