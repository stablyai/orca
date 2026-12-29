import { getMediaLibraryPermissionsAsync, PermissionStatus } from 'expo-image-picker'
import { useMemo } from 'react'
import { Platform } from 'react-native'
import { saveImageToPhotos, shareFile } from '../../../modules/orca-mobile-web-shell/src/index'
import {
  filePreviewExtension,
  filePreviewForPath
} from '../../../../src/shared/file-preview/file-preview-kind'
import { mobileFileMediaMime } from '../../files/media/mobile-file-media'
import { fileShareParamsSchema } from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import { videoSaveParamsSchema } from '../../mobile-web-shell/bridge/native-capabilities/bridge-video-save-verb'
import { BridgeNativeVerbRefusedError } from '../../mobile-web-shell/host-bridge/bridge-host-errors'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { createNativeHostFileHandoff } from '../host-file-handoff/native-host-file-handoff'

// Android's share intent needs a type; iOS reads it from the file's extension.
const UNKNOWN_FILE_MIME = 'application/octet-stream'

// Common workspace/attachment extensions not covered by preview/media tables.
const COMMON_SHARE_FILE_MIME_TYPES: Readonly<Record<string, string>> = {
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.rtf': 'application/rtf',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.7z': 'application/x-7z-compressed',
  '.rar': 'application/vnd.rar'
}

/**
 * Resolves the MIME type passed to the native share sheet (#91594).
 * On Android, expo-file-system's `file.type` delegates to `MimeTypeMap.getFileExtensionFromUrl`,
 * which returns empty when the filename contains spaces or non-ASCII characters (e.g. `报告 1.pdf`,
 * `截图 2026.png`). Derive from `file.name` before falling back to `application/octet-stream`.
 */
export function resolveNativeShareMimeType(file: { name: string; type?: string | null }): string {
  const nativeType = file.type?.trim()
  if (nativeType) {
    return nativeType
  }
  const fromPreview = filePreviewForPath(file.name)?.mimeType
  if (fromPreview) {
    return fromPreview
  }
  const fromMedia = mobileFileMediaMime(file.name)
  if (fromMedia) {
    return fromMedia
  }
  const extension = filePreviewExtension(file.name)
  return (extension && COMMON_SHARE_FILE_MIME_TYPES[extension]) || UNKNOWN_FILE_MIME
}

// Serves native.file.share: the system share sheet (Save to Files on iOS) for any workspace file up to the download cap.
export function createNativeFileSharer(
  readClient: () => RpcClient | null,
  isFocused: () => boolean
) {
  const handoff = createNativeHostFileHandoff({
    folder: 'orca-file-share',
    noun: 'file',
    outdatedHostCode: 'native_file_host_outdated',
    allowEmpty: true,
    readClient,
    isFocused,
    // The image share's native code takes any file: iOS hands the URL to the activity sheet, Android sends the content URI.
    present: (uri, file) => shareFile(uri, resolveNativeShareMimeType(file))
  })
  return {
    serve: async (params: unknown): Promise<Record<string, never>> => {
      const request = fileShareParamsSchema.parse(params)
      if (request.action === 'open') {
        await handoff.open(request)
      } else {
        handoff.cancel()
      }
      return {}
    },
    dispose: handoff.cancel
  }
}

// iOS asks for add-only access. From Android 10 the gallery takes a video without storage access, which Orca does not ask for.
function phoneSavesVideos(): boolean {
  return Platform.OS === 'ios' || (Platform.OS === 'android' && Number(Platform.Version) >= 29)
}

// Only reads the setting: asking here would make the app inactive, which cancels the save.
async function refuseDeniedPhotosAccess(): Promise<void> {
  const { status } = await getMediaLibraryPermissionsAsync(true)
  if (status === PermissionStatus.DENIED) {
    throw new BridgeNativeVerbRefusedError(
      'native_image_permission_denied',
      'Orca is not allowed to add to Photos'
    )
  }
}

type ShellGrants = {
  readonly routeGrants: readonly string[]
  readonly pageRouteGrants: readonly { pathname: string; grants: readonly string[] }[]
}

/** Drops Save where the phone lacks it. Both lists change together: a page hands a route to the shell when it lacks any grant listed for it. */
export function withSupportedVideoSave(grants: ShellGrants): ShellGrants {
  if (phoneSavesVideos()) {
    return grants
  }
  const supported = (names: readonly string[]) =>
    names.filter((name) => name !== 'native.video.save')
  return {
    routeGrants: supported(grants.routeGrants),
    pageRouteGrants: grants.pageRouteGrants.map((route) => ({
      ...route,
      grants: supported(route.grants)
    }))
  }
}

export function useSupportedVideoSave({ routeGrants, pageRouteGrants }: ShellGrants): ShellGrants {
  return useMemo(
    () => withSupportedVideoSave({ routeGrants, pageRouteGrants }),
    [routeGrants, pageRouteGrants]
  )
}

// Held app-wide until a save settles: cancelling cannot stop its copy, and another save would clear its staged file or add a duplicate.
let savingVideo = false

// Serves native.video.save: copies a workspace video into the phone's gallery.
export function createNativeVideoSaver(
  readClient: () => RpcClient | null,
  isFocused: () => boolean
) {
  const handoff = createNativeHostFileHandoff({
    folder: 'orca-video-save',
    noun: 'video',
    outdatedHostCode: 'native_file_host_outdated',
    allowEmpty: false,
    readClient,
    isFocused,
    beforeDownload: Platform.OS === 'ios' ? refuseDeniedPhotosAccess : undefined,
    // The image save's native code picks the video gallery from the type.
    present: (uri, file) => saveImageToPhotos(uri, mobileFileMediaMime(file.name) ?? file.type)
  })
  return {
    serve: async (params: unknown): Promise<Record<string, never>> => {
      const request = videoSaveParamsSchema.parse(params)
      if (request.action === 'cancel') {
        handoff.cancel()
        return {}
      }
      if (!phoneSavesVideos()) {
        throw new BridgeNativeVerbRefusedError(
          'native_verb_ungranted',
          'this phone cannot save videos'
        )
      }
      if (savingVideo) {
        throw new BridgeNativeVerbRefusedError(
          'native_verb_failed',
          'another video is still being saved'
        )
      }
      savingVideo = true
      try {
        await handoff.open(request)
      } finally {
        savingVideo = false
      }
      return {}
    },
    dispose: handoff.cancel
  }
}
