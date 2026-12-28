import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import type { PendingNativeChatFile } from '../attachments/mobile-native-chat-file-attachment'
import type { PendingNativeChatImage } from '../attachments/mobile-native-chat-image-attachment'
import { draftTextHash } from '../../../../drafts/durable-draft-rows'

// Host paths only: a phone preview (data: or blob:) never outlives the page.
export type MobileNativeChatSavedImage = { path: string }
export type MobileNativeChatSavedFile = {
  name: string
  mime: string
  byteLength: number
  path: string
}

export function savedMobileNativeChatFiles(
  files: readonly PendingNativeChatFile[]
): MobileNativeChatSavedFile[] {
  return files.flatMap(({ name, mime, byteLength, path }) =>
    path === null ? [] : [{ name, mime, byteLength, path }]
  )
}

// Phone previews die with the page; a restored image chip shows its file name instead.
export function restoredImages(
  images: readonly MobileNativeChatSavedImage[]
): PendingNativeChatImage[] {
  return images.map(({ path }) => ({ id: createUuidV4(), path, previewUri: '' }))
}

export function restoredFiles(
  files: readonly MobileNativeChatSavedFile[]
): PendingNativeChatFile[] {
  return files.map((file) => ({ ...file, id: createUuidV4() }))
}

// A group post that failed and came back to the box; sent again unchanged, it keeps this id.
export type MobileNativeChatUnconfirmedPost = {
  id: string
  textHash: string
  textLength: number
  imagesHash: string
  restoredHash?: string
}

export function unconfirmedPostImagesHash(images: readonly MobileNativeChatSavedImage[]): string {
  return draftTextHash(JSON.stringify(images.map(({ path }) => path)))
}

export function createUnconfirmedPost(
  id: string,
  text: string,
  images: readonly MobileNativeChatSavedImage[],
  restoredHash?: string
): MobileNativeChatUnconfirmedPost {
  const trimmed = text.trim()
  return {
    id,
    textHash: draftTextHash(trimmed),
    textLength: trimmed.length,
    imagesHash: unconfirmedPostImagesHash(images),
    ...(restoredHash ? { restoredHash } : {})
  }
}
