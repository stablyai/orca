import { getMediaLibraryPermissionsAsync, PermissionStatus } from 'expo-image-picker'
import { useMemo } from 'react'
import { Platform } from 'react-native'
import { saveImageToPhotos, shareFile } from '../../../modules/orca-mobile-web-shell/src/index'
import { mobileFileMediaMime } from '../../files/media/mobile-file-media'
import { fileShareParamsSchema } from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import { videoSaveParamsSchema } from '../../mobile-web-shell/bridge/native-capabilities/bridge-video-save-verb'
import { BridgeNativeVerbRefusedError } from '../../mobile-web-shell/host-bridge/bridge-host-errors'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { createNativeHostFileHandoff } from '../host-file-handoff/native-host-file-handoff'

// Android's share intent needs a type; iOS reads it from the file's extension.
const UNKNOWN_FILE_MIME = 'application/octet-stream'

const SHARE_MIME_BY_EXTENSION: ReadonlyMap<string, string> = new Map<string, string>([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['bmp', 'image/bmp'],
  ['svg', 'image/svg+xml'],
  ['heic', 'image/heic'],
  ['heif', 'image/heif'],
  ['avif', 'image/avif'],
  ['ico', 'image/x-icon'],
  ['tif', 'image/tiff'],
  ['tiff', 'image/tiff'],
  ['pdf', 'application/pdf'],
  ['txt', 'text/plain'],
  ['md', 'text/markdown'],
  ['markdown', 'text/markdown'],
  ['json', 'application/json'],
  ['csv', 'text/csv'],
  ['xml', 'application/xml'],
  ['html', 'text/html'],
  ['htm', 'text/html'],
  ['css', 'text/css'],
  ['js', 'text/javascript'],
  ['mjs', 'text/javascript'],
  ['cjs', 'text/javascript'],
  ['ts', 'text/plain'],
  ['tsx', 'text/plain'],
  ['yaml', 'text/yaml'],
  ['yml', 'text/yaml'],
  ['rtf', 'application/rtf'],
  ['doc', 'application/msword'],
  ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['xls', 'application/vnd.ms-excel'],
  ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['ppt', 'application/vnd.ms-powerpoint'],
  ['pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['log', 'text/plain'],
  ['zip', 'application/zip'],
  ['gz', 'application/gzip'],
  ['gzip', 'application/gzip'],
  ['tar', 'application/x-tar'],
  ['7z', 'application/x-7z-compressed'],
  ['rar', 'application/vnd.rar'],
  ['mp3', 'audio/mpeg'],
  ['wav', 'audio/wav'],
  ['ogg', 'audio/ogg'],
  ['m4a', 'audio/mp4'],
  ['flac', 'audio/flac'],
  ['aac', 'audio/aac'],
  ['mp4', 'video/mp4'],
  ['mov', 'video/quicktime'],
  ['webm', 'video/webm'],
  ['mkv', 'video/x-matroska'],
  ['avi', 'video/x-msvideo']
])

type SharedFileMetadata = {
  readonly type?: string | null
  readonly name?: string | null
  readonly uri?: string | null
}

function decodeSegmentSafely(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function extensionFromPathOrUri(value: string, isUri: boolean): string | null {
  const withoutQuery = isUri ? (value.split(/[?#]/, 1)[0] ?? '') : value
  const rawSegment = withoutQuery.split(/[/\\]/).pop() ?? ''
  const basename = decodeSegmentSafely(rawSegment).split(/[/\\]/).pop() ?? ''
  const dot = basename.lastIndexOf('.')
  if (dot <= 0 || dot === basename.length - 1) {
    return null
  }
  return basename.slice(dot + 1).toLowerCase()
}

// Android's expo-file-system file.type uses MimeTypeMap.getFileExtensionFromUrl, which returns empty on spaces or non-ASCII names.
function sharedFileMimeType(file: SharedFileMetadata): string {
  const explicit = file.type?.trim()
  if (explicit) {
    return explicit
  }
  const hasName = Boolean(file.name?.trim())
  const target = hasName ? (file.name ?? '') : (file.uri ?? '')
  const extension = target ? extensionFromPathOrUri(target, !hasName) : null
  return (extension ? SHARE_MIME_BY_EXTENSION.get(extension) : undefined) ?? UNKNOWN_FILE_MIME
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
    present: (uri, file) => shareFile(uri, sharedFileMimeType(file))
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
