import { useCallback, useMemo } from 'react'
import { Platform } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { File as FsFile, FileMode, type Directory, type FileHandle } from 'expo-file-system'
import { useFocusEffect, useNavigation } from 'expo-router'
import { saveImageToPhotos, shareFile } from '../../../modules/orca-mobile-web-shell/src/index'
import {
  CLIPBOARD_IMAGE_MAX_SOURCE_BYTES,
  CLIPBOARD_IMAGE_TOO_LARGE_ERROR
} from '../../../../src/shared/clipboard/clipboard-image'
import { isKnownRasterImageMimeType } from '../../../../src/shared/file-preview/raster-image-preview-limits'
import {
  imageParamsSchema,
  type BridgeImageRunParams
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-image-verbs'
import { BridgeNativeVerbRefusedError } from '../../mobile-web-shell/host-bridge/bridge-host-errors'
import { decodeCanonicalBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import {
  resolveShareAttachment,
  resolveShareMimeType
} from '../file-sharing/mobile-share-file-metadata'
import { freshCacheFolder } from '../media-picking/native-media-device'
import { recomputeOn } from '../../hooks/recompute-on'

type Staged = { folder: Directory; file: FsFile; handle: FileHandle; byteLength: number }

type Ready = { file: FsFile; mime: string }

const IMAGE_HEADER_SNIFF_BYTES = 32

function tooLarge(): BridgeNativeVerbRefusedError {
  return new BridgeNativeVerbRefusedError('native_media_too_large', CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
}

async function readImageHeaderBytes(file: FsFile): Promise<Uint8Array | null> {
  if (!file.exists) {
    return null
  }
  const handle = file.open(FileMode.ReadOnly)
  try {
    return typeof handle.readBytes === 'function'
      ? await handle.readBytes(IMAGE_HEADER_SNIFF_BYTES)
      : null
  } catch {
    return null
  } finally {
    handle.close()
  }
}

// Photos and share targets pick the format from the extension, so the file carries a safe name and matching extension.
async function namedForMime(
  file: FsFile,
  folder: Directory,
  mime: string,
  preferredName?: string | null
): Promise<Ready> {
  const { fileName, mimeType } = resolveShareAttachment({
    originalName: preferredName,
    cachedName: file.name,
    knownMimeType: mime,
    fallbackStem: 'image'
  })
  const named = new FsFile(folder, fileName)
  // A download can already carry the name; moving a file onto itself throws on iOS.
  if (named.uri !== file.uri) {
    await file.move(named)
  }
  return { file: named, mime: mimeType }
}

async function download(url: string, preferredName?: string | null): Promise<Ready> {
  const folder = freshCacheFolder('orca-image-actions')
  const file = await FsFile.downloadFileAsync(url, folder)
  let detectedMime = file.type
  if (!isKnownRasterImageMimeType(detectedMime ?? undefined)) {
    const headerBytes = await readImageHeaderBytes(file)
    detectedMime = resolveShareMimeType({
      fileName: preferredName ?? file.name,
      knownMimeType: file.type,
      headerBytes
    })
  }
  const raster = isKnownRasterImageMimeType(detectedMime ?? undefined)
  if (!raster || !detectedMime || file.size > CLIPBOARD_IMAGE_MAX_SOURCE_BYTES) {
    folder.delete()
    throw raster ? tooLarge() : new Error('the link is not an image the phone can save')
  }
  return namedForMime(file, folder, detectedMime, preferredName)
}

function sharedUri(file: FsFile): string {
  return Platform.OS === 'android' ? file.contentUri : file.uri
}

// Serves native.image.act for one page session: staged chunks, then one copy, save or share on the user's tap.
export function createNativeImageActions(isFocused: () => boolean) {
  let staged: Staged | null = null
  let disposals = 0

  const dropStaged = () => {
    staged?.handle.close()
    staged = null
  }

  // A covered or replaced page must not raise a share sheet or permission prompt over another screen, even after a slow download.
  const assertLive = (generation: number) => {
    if (generation !== disposals || !isFocused()) {
      throw new Error('the image page is no longer shown')
    }
  }

  const stage = async (offset: number, base64: string) => {
    const bytes = decodeCanonicalBase64Bytes(base64)
    if (!bytes) {
      throw new BridgeNativeVerbRefusedError('native_verb_params', 'the image chunk is not base64')
    }
    if (offset === 0) {
      dropStaged()
      const folder = freshCacheFolder('orca-image-actions')
      const file = new FsFile(folder, 'image.bin')
      file.create({ overwrite: true })
      staged = { folder, file, handle: file.open(), byteLength: 0 }
    }
    if (!staged || staged.byteLength !== offset) {
      throw new BridgeNativeVerbRefusedError(
        'native_media_range',
        'the image chunk does not continue the staged image'
      )
    }
    if (offset + bytes.byteLength > CLIPBOARD_IMAGE_MAX_SOURCE_BYTES) {
      dropStaged()
      throw tooLarge()
    }
    const current = staged
    await current.handle.writeBytes(bytes)
    if (staged === current) {
      current.byteLength += bytes.byteLength
    }
  }

  const takeStaged = async (
    mime: string,
    byteLength: number,
    preferredName?: string | null
  ): Promise<Ready> => {
    const current = staged
    dropStaged()
    if (!current || current.byteLength !== byteLength) {
      throw new BridgeNativeVerbRefusedError(
        'native_media_range',
        'the staged image is incomplete or was replaced'
      )
    }
    return namedForMime(current.file, current.folder, mime, preferredName)
  }

  const run = async ({ operation, fileName, source }: BridgeImageRunParams) => {
    const generation = disposals
    assertLive(generation)
    const { file, mime } =
      source.kind === 'staged'
        ? await takeStaged(source.mime, source.byteLength, fileName)
        : await download(source.url, fileName)
    assertLive(generation)
    if (operation === 'copy') {
      await Clipboard.setImageAsync(await file.base64())
    } else if (operation === 'save') {
      await saveImageToPhotos(sharedUri(file), mime)
    } else {
      await shareFile(sharedUri(file), mime)
    }
  }

  return {
    serve: async (params: unknown): Promise<Record<string, never>> => {
      const request = imageParamsSchema.parse(params)
      await (request.action === 'stage' ? stage(request.offset, request.base64) : run(request))
      return {}
    },
    dispose: () => {
      disposals += 1
      dropStaged()
    }
  }
}

export function useNativeImageActions(
  sessionId: string | null
): (params: unknown) => Promise<unknown> {
  const navigation = useNavigation()
  const actions = useMemo(
    () => recomputeOn([sessionId], () => createNativeImageActions(navigation.isFocused)),
    // A new page session is a new document; it must not inherit a half-staged image.
    [navigation, sessionId]
  )
  useFocusEffect(useCallback(() => () => actions.dispose(), [actions]))
  return actions.serve
}
