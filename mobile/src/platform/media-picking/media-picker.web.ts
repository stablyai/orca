import { useMemo } from 'react'
import type { BridgeMediaItem } from '../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'
import {
  readStagedMediaBytes,
  readStagedMediaItem,
  releaseAllStagedMedia,
  releaseStagedMedia
} from '../../mobile-web-shell/bridge/native-capabilities/staged-media-bytes'
import {
  NativeVerbError,
  useNativeVerbs,
  type NativeVerbs
} from '../../mobile-web-shell/bridge/native-capabilities/use-native-verbs'
import {
  MOBILE_PICKED_FILE_MAX_BYTES,
  MobileFileTooLargeError,
  MobilePickedFileGoneError,
  MobilePickedFilesBusyError,
  type MediaPicker,
  type MobileImageSource,
  type MobilePickedFileSource,
  type StagedMobileFile,
  type PickedMobileFile,
  type PickedMobileImage
} from './media-picker-contract'
import { isPickedImageMime, mobilePickedFileFallbackName } from './mobile-picked-file-name'
import { CLIPBOARD_IMAGE_MAX_SOURCE_BYTES } from '../../../../src/shared/clipboard/clipboard-image'

const PICKED_FILE_KEEP_ALIVE_MS = 2 * 60_000

// Read staged handles in chunks because images exceed reply caps; release every handle, including unused extras, before the eight-item registry fills.
// Refusals reject; only user cancellation returns an empty selection.

// The page cannot load a native cache URI; the composer falls back to an inline data URI.
function pickedImage(
  base64: string,
  fileName: string | undefined,
  mime: string,
  hasMore: boolean
): PickedMobileImage {
  return hasMore ? { base64, fileName, mime, hasMore: true } : { base64, fileName, mime }
}

// Older shells lack nameMedia; derive a filename from MIME instead.
async function pickedFileName(
  verbs: NativeVerbs,
  item: BridgeMediaItem,
  index: number
): Promise<string> {
  return (
    (verbs.canNameMedia ? await verbs.nameMedia(item.handle) : null) ??
    mobilePickedFileFallbackName(item.mime, index)
  )
}

async function* readPicked(
  verbs: NativeVerbs,
  items: readonly BridgeMediaItem[],
  source: MobileImageSource
): AsyncGenerator<PickedMobileImage> {
  const unread = [...items]
  try {
    let index = 0
    while (unread.length > 0) {
      const item = unread[0]!
      index += 1
      const fileName =
        source === 'files' && !isPickedImageMime(item.mime)
          ? await pickedFileName(verbs, item, index)
          : undefined
      if (item.byteLength > CLIPBOARD_IMAGE_MAX_SOURCE_BYTES) {
        throw new MobileFileTooLargeError(fileName ?? null, CLIPBOARD_IMAGE_MAX_SOURCE_BYTES)
      }
      const base64 = await readStagedMediaItem(verbs, item)
      // Release before yielding because callers may stop after one image and strand scarce handles.
      unread.shift()
      await releaseStagedMedia(verbs, item.handle)
      yield pickedImage(base64, fileName, item.mime, unread.length > 0)
    }
  } finally {
    await releaseAllStagedMedia(verbs, unread)
  }
}

async function pickFileItems(
  verbs: NativeVerbs,
  from: MobilePickedFileSource
): Promise<readonly BridgeMediaItem[]> {
  try {
    return await verbs.pickMedia(from, true)
  } catch (error) {
    throw error instanceof NativeVerbError && error.reason === 'native_media_too_large'
      ? new MobileFileTooLargeError(null, null)
      : error
  }
}

async function* readPickedFiles(
  verbs: NativeVerbs,
  items: readonly BridgeMediaItem[]
): AsyncGenerator<PickedMobileFile> {
  const unread = [...items]
  // Files waiting behind a long upload would pass the shell's idle limit; any read renews them.
  const keepAlive = setInterval(() => {
    for (const waiting of unread) {
      void verbs.readMedia(waiting.handle, 0, 1).catch(() => {})
    }
  }, PICKED_FILE_KEEP_ALIVE_MS)
  try {
    let index = 0
    while (unread.length > 0) {
      const item = unread.shift()!
      index += 1
      try {
        const name = await pickedFileName(verbs, item, index)
        if (item.byteLength > MOBILE_PICKED_FILE_MAX_BYTES) {
          throw new MobileFileTooLargeError(name)
        }
        // Held until the caller asks for the next file: its upload reads the handle while this generator waits.
        yield {
          name,
          mime: item.mime,
          byteLength: item.byteLength,
          readBytes: () => goneWhenUnknownBytes(readStagedMediaBytes(verbs, item))
        }
      } finally {
        await releaseStagedMedia(verbs, item.handle)
      }
    }
  } finally {
    clearInterval(keepAlive)
    await releaseAllStagedMedia(verbs, unread)
  }
}

function goneWhenUnknown(error: unknown): never {
  throw error instanceof NativeVerbError && error.reason === 'native_media_handle_unknown'
    ? new MobilePickedFileGoneError()
    : error
}

async function* goneWhenUnknownBytes(bytes: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  try {
    yield* bytes
  } catch (error) {
    goneWhenUnknown(error)
  }
}

// Names are read before returning so the caller can show every row at once; any failure frees every handle.
async function stagedFiles(verbs: NativeVerbs): Promise<readonly StagedMobileFile[]> {
  const items = await pickFileItems(verbs, 'files').catch((error: unknown) => {
    throw error instanceof NativeVerbError && error.reason === 'native_media_handle_cap'
      ? new MobilePickedFilesBusyError()
      : error
  })
  try {
    const files: StagedMobileFile[] = []
    for (const [index, item] of items.entries()) {
      files.push({
        name: await pickedFileName(verbs, item, index + 1),
        byteLength: item.byteLength,
        read: (offset, length) =>
          verbs.readMedia(item.handle, offset, length).catch(goneWhenUnknown),
        // Any read refreshes the shell's idle clock; one byte is the cheapest.
        keepAlive: async () => {
          await verbs.readMedia(item.handle, 0, 1).catch(goneWhenUnknown)
        },
        release: () => releaseStagedMedia(verbs, item.handle)
      })
    }
    return files
  } catch (error) {
    await releaseAllStagedMedia(verbs, items)
    throw error
  }
}

export function useMediaPicker(): MediaPicker {
  const verbs = useNativeVerbs()

  return useMemo<MediaPicker>(
    () => ({
      pickImage: async (source) => {
        for await (const image of readPicked(verbs, await verbs.pickMedia(source, false), source)) {
          return image
        }
        return null
      },
      pickImages: (source) => ({
        [Symbol.asyncIterator]: async function* () {
          yield* readPicked(verbs, await verbs.pickMedia(source, true), source)
        }
      }),
      pickFiles: (from = 'files') => ({
        [Symbol.asyncIterator]: async function* () {
          yield* readPickedFiles(verbs, await pickFileItems(verbs, from))
        }
      }),
      ...(verbs.canPickMedia ? { pickStagedFiles: () => stagedFiles(verbs) } : {})
    }),
    [verbs]
  )
}
