import * as DocumentPicker from 'expo-document-picker'
import { File as FsFile, FileMode } from 'expo-file-system'
import * as ImagePicker from 'expo-image-picker'
import { Platform } from 'react-native'
import {
  CLIPBOARD_IMAGE_MAX_SOURCE_BYTES,
  assertClipboardImageBase64LengthWithinLimit,
  assertClipboardImageByteLengthWithinLimit
} from '../../../../src/shared/clipboard/clipboard-image'
import { MobileImageBase64Accumulator } from './mobile-image-base64-accumulator'
import { isPickedImageMime } from '../../platform/media-picking/mobile-picked-file-name'
// Import permission errors from the Expo-free contract so page-side catches cannot pull native picker code into the bundle.
import { CameraPermissionError } from '../../platform/media-picking/media-picker-contract'
import type {
  MobileImageSource,
  MobileRecentPhotoPick,
  PickedMobileImage
} from '../../platform/media-picking/media-picker-contract'
import type { RecentPhotoDevice } from '../../platform/media-picking/native-recent-photos'

const MOBILE_IMAGE_READ_CHUNK_BYTES = 256 * 1024
export const MOBILE_IMAGE_LIBRARY_SELECTION_LIMIT = 10

/** Library picks that agents and the page's canvas can read: HEIC arrives as JPEG on both platforms. */
export function agentReadableLibraryImageOptions(): ImagePicker.ImagePickerOptions {
  return {
    // Android hands back HEIC as-is at quality 1, which its WebView can't decode; below 1 it re-encodes to JPEG.
    quality: Platform.OS === 'android' ? 0.99 : 1,
    // iOS otherwise hands back HEIC as-is, which agents can't read; Compatible gives JPEG.
    preferredAssetRepresentationMode:
      ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible
  }
}

type MobileImageFileHandle = {
  readonly size: number | null
  readBytes(length: number): Promise<Uint8Array>
  close(): void
}

type MobileImageFile = {
  readonly size: number
  open(mode?: FileMode): MobileImageFileHandle
}

export type MobileImageFileFactory = (uri: string) => MobileImageFile

export function defaultMobileImageFileFactory(uri: string): MobileImageFile {
  return new FsFile(uri)
}

export async function readUriAsBase64(
  uri: string,
  declaredSize: number | undefined | null,
  createFile: MobileImageFileFactory,
  assertBytes: (byteLength: number) => void = assertClipboardImageByteLengthWithinLimit
): Promise<string> {
  if (typeof declaredSize === 'number' && Number.isFinite(declaredSize)) {
    assertBytes(declaredSize)
  }

  const file = createFile(uri)
  assertBytes(file.size)
  const handle = file.open(FileMode.ReadOnly)
  try {
    if (handle.size !== null) {
      assertBytes(handle.size)
    }
    const accumulator = new MobileImageBase64Accumulator()
    let bytesRead = 0
    while (bytesRead <= CLIPBOARD_IMAGE_MAX_SOURCE_BYTES) {
      const requested = Math.min(
        MOBILE_IMAGE_READ_CHUNK_BYTES,
        CLIPBOARD_IMAGE_MAX_SOURCE_BYTES - bytesRead + 1
      )
      const bytes = await handle.readBytes(requested)
      if (bytes.byteLength === 0) {
        break
      }
      bytesRead += bytes.byteLength
      assertBytes(bytesRead)
      accumulator.append(bytes)
    }
    const base64 = accumulator.finish()
    assertClipboardImageBase64LengthWithinLimit(base64.length)
    return base64
  } finally {
    handle.close()
  }
}

async function* pickFromCamera(
  requestPermission: typeof ImagePicker.requestCameraPermissionsAsync = ImagePicker.requestCameraPermissionsAsync,
  launch: typeof ImagePicker.launchCameraAsync = ImagePicker.launchCameraAsync,
  createFile: MobileImageFileFactory = defaultMobileImageFileFactory
): AsyncGenerator<PickedMobileImage> {
  const permission = await requestPermission()
  if (!permission.granted) {
    throw new CameraPermissionError()
  }
  const result = await launch({
    mediaTypes: ['images'],
    base64: false,
    quality: 1
  })
  if (result.canceled) {
    return
  }
  for (const asset of result.assets) {
    if (!asset.uri) {
      continue
    }
    const base64 = await readUriAsBase64(asset.uri, asset.fileSize, createFile)
    if (base64) {
      yield { base64, uri: asset.uri }
    }
  }
}

async function* pickFromLibrary(
  multiple: boolean,
  launch: typeof ImagePicker.launchImageLibraryAsync = ImagePicker.launchImageLibraryAsync,
  createFile: MobileImageFileFactory = defaultMobileImageFileFactory
): AsyncGenerator<PickedMobileImage> {
  // Expo’s OS library picker (PHPicker on iOS 14+, Photo Picker on Android) needs no permission preflight.
  const result = await launch({
    mediaTypes: ['images'],
    base64: false,
    allowsMultipleSelection: multiple,
    ...(multiple
      ? { selectionLimit: MOBILE_IMAGE_LIBRARY_SELECTION_LIMIT, orderedSelection: true }
      : {}),
    ...agentReadableLibraryImageOptions()
  })
  if (result.canceled) {
    return
  }
  const usable = result.assets.filter((asset) => Boolean(asset.uri))
  const capped = multiple
    ? usable.slice(0, MOBILE_IMAGE_LIBRARY_SELECTION_LIMIT)
    : usable.slice(0, 1)
  let firstFailure: { readonly error: unknown } | null = null
  for (let index = 0; index < capped.length; index += 1) {
    const asset = capped[index]!
    let base64: string
    try {
      base64 = await readUriAsBase64(asset.uri, asset.fileSize, createFile)
    } catch (error) {
      if (!multiple || capped.length <= 1) {
        throw error
      }
      firstFailure ??= { error }
      continue
    }
    if (base64) {
      yield index + 1 < capped.length
        ? { base64, uri: asset.uri, hasMore: true }
        : { base64, uri: asset.uri }
    }
  }
  if (firstFailure) {
    throw firstFailure.error
  }
}

async function* pickFromFiles(
  multiple: boolean,
  launch: typeof DocumentPicker.getDocumentAsync = DocumentPicker.getDocumentAsync,
  createFile: MobileImageFileFactory = defaultMobileImageFileFactory
): AsyncGenerator<PickedMobileImage> {
  const result = await launch({
    type: '*/*',
    multiple,
    copyToCacheDirectory: true
  })
  if (result.canceled) {
    return
  }
  const usable = result.assets.filter((asset) => Boolean(asset.uri))
  const capped = multiple
    ? usable.slice(0, MOBILE_IMAGE_LIBRARY_SELECTION_LIMIT)
    : usable.slice(0, 1)
  let firstFailure: { readonly error: unknown } | null = null
  for (let index = 0; index < capped.length; index += 1) {
    const asset = capped[index]!
    let base64: string
    try {
      base64 = await readUriAsBase64(asset.uri, asset.size, createFile)
    } catch (error) {
      if (!multiple || capped.length <= 1) {
        throw error
      }
      firstFailure ??= { error }
      continue
    }
    if (base64) {
      const fileName = isPickedImageMime(asset.mimeType)
        ? undefined
        : asset.name.trim() || 'attachment'
      yield index + 1 < capped.length
        ? { base64, uri: asset.uri, fileName, hasMore: true }
        : { base64, uri: asset.uri, fileName }
    }
  }
  if (firstFailure) {
    throw firstFailure.error
  }
}

// Rendered JPEG copies keep the same byte ceiling as library picks; the copy doubles as the chip preview.
export async function* pickRecentPhotos(
  ids: readonly string[],
  device: Pick<RecentPhotoDevice, 'render' | 'discard'>,
  createFile: MobileImageFileFactory = defaultMobileImageFileFactory
): AsyncGenerator<PickedMobileImage> {
  for (const id of ids) {
    const photo = await device.render(id)
    let base64: string
    try {
      base64 = await readUriAsBase64(photo.uri, null, createFile)
    } catch (error) {
      // A refused copy never becomes a chip preview, so nothing else would delete it.
      device.discard(photo.uri)
      throw error
    }
    yield { base64, uri: photo.uri }
  }
}

// A rendered copy the upload refused or never published has no chip to delete it later, so release does.
export function pickRecentPhotoSelection(
  ids: readonly string[],
  device: Pick<RecentPhotoDevice, 'render' | 'discard'>,
  createFile?: MobileImageFileFactory
): MobileRecentPhotoPick {
  const handedOut: string[] = []
  return {
    recentPhotos: (async function* () {
      for await (const photo of pickRecentPhotos(ids, device, createFile)) {
        if (photo.uri) {
          handedOut.push(photo.uri)
        }
        yield photo
      }
    })(),
    release: (kept) => {
      for (const uri of handedOut.splice(0)) {
        if (!kept.includes(uri)) {
          device.discard(uri)
        }
      }
    }
  }
}

type MobileImagePickerDeps = {
  readonly requestCameraPermission?: typeof ImagePicker.requestCameraPermissionsAsync
  readonly launchCamera?: typeof ImagePicker.launchCameraAsync
  readonly launchLibrary?: typeof ImagePicker.launchImageLibraryAsync
  readonly launchFiles?: typeof DocumentPicker.getDocumentAsync
  readonly createFile?: MobileImageFileFactory
}

function pickMobileImagesWithMode(
  source: MobileImageSource,
  multiple: boolean,
  deps?: MobileImagePickerDeps
): AsyncIterable<PickedMobileImage> {
  if (source === 'camera') {
    return pickFromCamera(deps?.requestCameraPermission, deps?.launchCamera, deps?.createFile)
  }
  if (source === 'library') {
    return pickFromLibrary(multiple, deps?.launchLibrary, deps?.createFile)
  }
  return pickFromFiles(multiple, deps?.launchFiles, deps?.createFile)
}

export async function pickMobileImage(
  source: MobileImageSource,
  deps?: MobileImagePickerDeps
): Promise<PickedMobileImage | null> {
  for await (const image of pickMobileImagesWithMode(source, false, deps)) {
    return image
  }
  return null
}

export function pickMobileImages(
  source: MobileImageSource,
  deps?: MobileImagePickerDeps
): AsyncIterable<PickedMobileImage> {
  return pickMobileImagesWithMode(source, true, deps)
}
