import { Platform } from 'react-native'
import type { File as FsFile } from 'expo-file-system'
import { isKnownRasterImageMimeType } from '../../../../src/shared/file-preview/raster-image-preview-limits'
import {
  saveFileToDownloads,
  saveImageToPhotos,
  shareFile
} from '../../../modules/orca-mobile-web-shell/src/index'
import { fileShareParamsSchema } from '../../mobile-web-shell/bridge/native-capabilities/bridge-file-share-verb'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { createNativeHostFileHandoff } from '../host-file-handoff/native-host-file-handoff'

// Android's share intent needs a type; iOS reads it from the file's extension.
const UNKNOWN_FILE_MIME = 'application/octet-stream'

// An image goes where the image viewer's Save puts it, another file into Android's Downloads.
// iOS keeps other files only through its share sheet's Save to Files, so that answers false.
async function saveToPhone(uri: string, file: FsFile): Promise<boolean> {
  const mime = file.type || UNKNOWN_FILE_MIME
  if (isKnownRasterImageMimeType(mime)) {
    await saveImageToPhotos(uri, mime)
    return true
  }
  if (Platform.OS === 'android') {
    await saveFileToDownloads(uri, mime, file.name)
    return true
  }
  await shareFile(uri, mime)
  return false
}

// Serves native.file.share: the system share sheet, or a copy kept on the phone, for any host file up to the download cap.
export function createNativeFileSharer(
  readClient: () => RpcClient | null,
  isFocused: () => boolean
) {
  // The handoff presents one file at a time, so the request in flight says how.
  let saving = false
  let saved = false
  const handoff = createNativeHostFileHandoff({
    folder: 'orca-file-share',
    noun: 'file',
    outdatedHostCode: 'native_file_host_outdated',
    allowEmpty: true,
    readClient,
    isFocused,
    // The image share's native code takes any file: iOS hands the URL to the activity sheet, Android sends the content URI.
    present: async (uri, file) => {
      if (saving) {
        saved = await saveToPhone(uri, file)
      } else {
        await shareFile(uri, file.type || UNKNOWN_FILE_MIME)
      }
    }
  })
  return {
    serve: async (params: unknown): Promise<{ saved?: boolean }> => {
      const request = fileShareParamsSchema.parse(params)
      if (request.action === 'cancel') {
        handoff.cancel()
        return {}
      }
      const { action, ...file } = request
      saving = action === 'save'
      saved = false
      await handoff.open(file)
      return action === 'save' ? { saved } : {}
    },
    dispose: handoff.cancel
  }
}
