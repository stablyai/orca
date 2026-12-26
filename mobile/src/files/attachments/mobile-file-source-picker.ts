import * as DocumentPicker from 'expo-document-picker'
import {
  MOBILE_PICKED_FILE_MAX_BYTES,
  MobileFileTooLargeError,
  type PickedMobileFile
} from '../../platform/media-picking/media-picker-contract'
import {
  defaultMobileImageFileFactory,
  readUriAsBase64,
  type MobileImageFileFactory
} from './mobile-image-source-picker'
import { base64DecodedByteLength } from '../../../../src/shared/agent-session/agent-session-attachments'

const UNKNOWN_FILE_MIME = 'application/octet-stream'

type MobileFilePickerDeps = {
  readonly launch?: typeof DocumentPicker.getDocumentAsync
  readonly createFile?: MobileImageFileFactory
}

// An oversized file stops the pick; files already yielded remain with the caller.
export async function* pickMobileFiles(
  deps?: MobileFilePickerDeps
): AsyncGenerator<PickedMobileFile> {
  const launch = deps?.launch ?? DocumentPicker.getDocumentAsync
  const createFile = deps?.createFile ?? defaultMobileImageFileFactory
  const result = await launch({ type: '*/*', multiple: true, copyToCacheDirectory: true })
  if (result.canceled) {
    return
  }
  for (const asset of result.assets) {
    if (asset.uri) {
      yield await readMobileFile(asset.uri, asset, createFile)
    }
  }
}

// Shared by the picker and Android share intake so both refuse the same file sizes.
export async function readMobileFile(
  uri: string,
  asset: {
    readonly name: string
    readonly mimeType?: string | null
    readonly size?: number | null
  },
  createFile: MobileImageFileFactory = defaultMobileImageFileFactory
): Promise<PickedMobileFile> {
  const name = asset.name.trim() || 'attachment'
  const base64 = await readUriAsBase64(uri, asset.size, createFile, (byteLength) => {
    if (!Number.isFinite(byteLength) || byteLength > MOBILE_PICKED_FILE_MAX_BYTES) {
      throw new MobileFileTooLargeError(name)
    }
  })
  return {
    name,
    mime: asset.mimeType ?? UNKNOWN_FILE_MIME,
    byteLength: base64DecodedByteLength(base64),
    base64
  }
}
