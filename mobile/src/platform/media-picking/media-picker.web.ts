import { useMemo } from 'react'
import { CLIPBOARD_IMAGE_TOO_LARGE_ERROR } from '../../../../src/shared/clipboard/clipboard-image'
import type {
  BridgeMediaItem,
  BridgeMediaSkipped
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'
import {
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
  CameraPermissionError,
  ImageLibraryPermissionError,
  MobileFileTooLargeError,
  MobilePickedFileGoneError,
  MobilePickedFilesBusyError,
  type MediaPicker,
  type MobileImageSource,
  type StagedMobileFile,
  type PickedMobileFile,
  type PickedMobileImage
} from './media-picker-contract'
import { isPickedImageMime, mobilePickedFileFallbackName } from './mobile-picked-file-name'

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

function mapImageMediaVerbError(error: unknown): unknown {
  if (error instanceof NativeVerbError && error.reason === 'native_media_too_large') {
    return new Error(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
  }
  if (error instanceof NativeVerbError && error.reason === 'native_media_permission_denied') {
    return new ImageLibraryPermissionError()
  }
  return error
}

async function pickImageItems(
  verbs: NativeVerbs,
  source: MobileImageSource,
  multiple: boolean
): Promise<readonly BridgeMediaItem[]> {
  try {
    return await verbs.pickMedia(source, multiple)
  } catch (error) {
    const deniedCamera =
      source === 'camera' &&
      error instanceof NativeVerbError &&
      error.reason === 'native_media_permission_denied'
    throw deniedCamera ? new CameraPermissionError() : mapImageMediaVerbError(error)
  }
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
      const base64 = await readStagedMediaItem(verbs, item)
      // Release before yielding because callers may stop after one image and strand scarce handles.
      unread.shift()
      await releaseStagedMedia(verbs, item.handle)
      yield pickedImage(base64, fileName, item.mime, unread.length > 0)
    }
  } catch (error) {
    throw mapImageMediaVerbError(error)
  } finally {
    await releaseAllStagedMedia(verbs, unread)
  }
}

type SkippedReadResult =
  | { readonly ok: true; readonly skipped: BridgeMediaSkipped | null }
  | { readonly ok: false; readonly error: unknown }

async function captureLastPickSkipped(verbs: NativeVerbs): Promise<SkippedReadResult> {
  if (!verbs.canReadMediaSkipped) {
    return { ok: true, skipped: null }
  }
  try {
    return { ok: true, skipped: await verbs.readMediaSkipped() }
  } catch (error) {
    return { ok: false, error }
  }
}

function throwSkippedImageError(result: SkippedReadResult): void {
  if (!result.ok) {
    throw result.error
  }
  if (!result.skipped || result.skipped.count <= 0) {
    return
  }
  throw result.skipped.reason === 'native_media_too_large'
    ? new Error(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
    : new Error('Failed to read picked media')
}

function throwSkippedFileError(skipped: BridgeMediaSkipped | null): void {
  if (!skipped || skipped.count <= 0) {
    return
  }
  throw skipped.reason === 'native_media_too_large'
    ? new MobileFileTooLargeError(null)
    : new Error('Failed to read picked file')
}

function throwCapturedSkippedFileError(result: SkippedReadResult): void {
  if (!result.ok) {
    throw result.error
  }
  throwSkippedFileError(result.skipped)
}

async function pickFileItems(verbs: NativeVerbs): Promise<readonly BridgeMediaItem[]> {
  try {
    return await verbs.pickMedia('files', true)
  } catch (error) {
    throw error instanceof NativeVerbError && error.reason === 'native_media_too_large'
      ? new MobileFileTooLargeError(null)
      : error
  }
}

async function* readPickedFiles(
  verbs: NativeVerbs,
  items: readonly BridgeMediaItem[]
): AsyncGenerator<PickedMobileFile> {
  const unread = [...items]
  try {
    let index = 0
    while (unread.length > 0) {
      const item = unread[0]!
      index += 1
      const name = await pickedFileName(verbs, item, index)
      const base64 = await readStagedMediaItem(verbs, item)
      unread.shift()
      await releaseStagedMedia(verbs, item.handle)
      yield { name, mime: item.mime, byteLength: item.byteLength, base64 }
    }
  } finally {
    await releaseAllStagedMedia(verbs, unread)
  }
}

function recentPhotosPicker(verbs: NativeVerbs): MediaPicker['pickRecentPhotos'] {
  if (!verbs.canPickMedia || !verbs.canPickRecentPhotos) {
    return null
  }
  return async () => {
    const { items } = await verbs.pickRecentPhotos().catch((error: unknown) => {
      throw mapImageMediaVerbError(error)
    })
    if (items.length === 0) {
      return null
    }
    const skipped = await captureLastPickSkipped(verbs)
    return {
      recentPhotos: {
        async *[Symbol.asyncIterator]() {
          yield* readPicked(verbs, items, 'library')
          throwSkippedImageError(skipped)
        }
      },
      // Releasing a handle the reader already released is a normal false.
      release: () => void releaseAllStagedMedia(verbs, items)
    }
  }
}

function goneWhenUnknown(error: unknown): never {
  throw error instanceof NativeVerbError && error.reason === 'native_media_handle_unknown'
    ? new MobilePickedFileGoneError()
    : error
}

// Names are read before returning so the caller can show every row at once; any failure frees every handle.
async function stagedFiles(verbs: NativeVerbs): Promise<readonly StagedMobileFile[]> {
  const items = await pickFileItems(verbs).catch((error: unknown) => {
    throw error instanceof NativeVerbError && error.reason === 'native_media_handle_cap'
      ? new MobilePickedFilesBusyError()
      : error
  })
  try {
    // Explorer uploads take the full selection atomically; let skipped-read failures abort and release handles too.
    throwSkippedFileError(verbs.canReadMediaSkipped ? await verbs.readMediaSkipped() : null)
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
        for await (const image of readPicked(
          verbs,
          await pickImageItems(verbs, source, false),
          source
        )) {
          return image
        }
        return null
      },
      pickImages: (source) => ({
        async *[Symbol.asyncIterator]() {
          const items = await pickImageItems(verbs, source, true)
          // Reading the slot clears it, and a capture never wrote one.
          const skipped: SkippedReadResult =
            source === 'camera' ? { ok: true, skipped: null } : await captureLastPickSkipped(verbs)
          yield* readPicked(verbs, items, source)
          throwSkippedImageError(skipped)
        }
      }),
      pickFiles: () => ({
        async *[Symbol.asyncIterator]() {
          const items = await pickFileItems(verbs)
          const skipped = await captureLastPickSkipped(verbs)
          yield* readPickedFiles(verbs, items)
          throwCapturedSkippedFileError(skipped)
        }
      }),
      recentPhotos: null,
      pickRecentPhotos: recentPhotosPicker(verbs),
      canTakePhoto: verbs.canPickMedia && verbs.canTakePhoto,
      ...(verbs.canPickMedia ? { pickStagedFiles: () => stagedFiles(verbs) } : {})
    }),
    [verbs]
  )
}
