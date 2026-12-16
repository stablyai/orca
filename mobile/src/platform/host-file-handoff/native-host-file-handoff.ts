import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { AppState, Platform } from 'react-native'
import { File as FsFile } from 'expo-file-system'
import { useFocusEffect, useNavigation } from 'expo-router'
import { getRuntimePathBasename } from '../../../../src/shared/file-access/cross-platform-path'
import { attachmentBase64Ranges } from '../../../../src/shared/agent-session/agent-session-attachment-paged-read'
import {
  createMobileChatAttachmentReader,
  TEXT_ATTACHMENT_HOST_UPDATE_ERROR
} from '../../files/attachments/mobile-chat-attachment-read'
import { decodeCanonicalBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import {
  downloadMobileFileMedia,
  MOBILE_MEDIA_MAX_BYTES,
  type MobileMediaSink,
  type MobileMediaStat
} from '../../files/media/mobile-file-media-download'
import { createHostFileDownloadTargets, hostFileRefusal } from './host-file-download-target'
import type { BridgeTerminalArtifactFile } from '../../mobile-web-shell/bridge/native-capabilities/bridge-host-file-verbs'
import {
  BridgeNativeVerbRefusedError,
  type BridgeNativeRefusalCode
} from '../../mobile-web-shell/host-bridge/bridge-host-errors'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { discardUnreturnedMediaFile, freshCacheFolder } from '../media-picking/native-media-device'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { recomputeOn } from '../../hooks/recompute-on'
import {
  clearCachedHandoff,
  clientToken,
  findReusableCacheEntry,
  setCachedHandoff
} from './native-host-file-handoff-cache'

export type HostFileRequest =
  | { worktreeId: string; relativePath: string; executionHost?: `runtime:${string}` }
  | { attachmentPath: string; executionHost?: `runtime:${string}` }
  | { terminalArtifact: BridgeTerminalArtifactFile; executionHost?: `runtime:${string}` }

/** The host-side name of the requested file: its workspace path, attachment store path or granted absolute path. */
export function hostFileRequestPath(request: HostFileRequest): string {
  return 'attachmentPath' in request
    ? request.attachmentPath
    : 'terminalArtifact' in request
      ? request.terminalArtifact.absolutePath
      : request.relativePath
}

// A chat attachment lives in the host's attachment store, read by range like the page's preview.
async function downloadChatAttachment(
  client: RpcClient,
  path: string,
  sink: MobileMediaSink,
  signal: AbortSignal
): Promise<string> {
  const read = createMobileChatAttachmentReader(client)
  for await (const range of attachmentBase64Ranges(
    (request) => read(request, signal),
    path,
    MOBILE_MEDIA_MAX_BYTES
  )) {
    const bytes = decodeCanonicalBase64Bytes(range.base64)
    if (!bytes) {
      throw new Error('the attachment reply was not base64')
    }
    await sink.append(bytes)
  }
  return sink.finish()
}

function filePresentationUri(file: FsFile): string {
  return Platform.OS === 'android' ? file.contentUri : file.uri
}

// The host names the file; a name the phone's filesystem would read as a path or cut short is made safe, not trusted.
function safeStageBasename(hostPath: string): string {
  const basename = Array.from(getRuntimePathBasename(hostPath), (char) =>
    char === '/' || char === '\\' || char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f
      ? '_'
      : char
  ).join('')
  if (!basename || basename === '.' || basename === '..') {
    throw new BridgeNativeVerbRefusedError('native_verb_params', 'invalid file name')
  }
  return basename
}

function cacheFileSink(file: FsFile): MobileMediaSink {
  file.create({ overwrite: true })
  const handle = file.open()
  let closed = false
  const close = () => {
    if (!closed) {
      closed = true
      handle.close()
    }
  }
  return {
    append: (bytes) => handle.writeBytes(bytes),
    finish: () => {
      close()
      return filePresentationUri(file)
    },
    dispose: () => {
      close()
      discardUnreturnedMediaFile(file)
    }
  }
}

/**
 * Downloads one workspace file into the phone's cache, named as on the host, and hands it to a system
 * viewer or sheet. One at a time: a newer open or a cancel abandons the older download. Reopening or
 * sharing an unchanged file reuses the verified cached copy after confirming stat on the host.
 */
export function createNativeHostFileHandoff(options: {
  /** The cache folder, cleared on each download miss. */
  folder: string
  /** Names what failed in errors the shell logs; the page shows its own copy per code. */
  noun: string
  outdatedHostCode: BridgeNativeRefusalCode
  allowEmpty: boolean
  readClient: () => RpcClient | null
  isFocused: () => boolean
  beforeDownload?: (request: HostFileRequest) => Promise<void>
  present: (uri: string, file: FsFile) => Promise<void>
}) {
  let current: AbortController | null = null
  const downloads = createHostFileDownloadTargets()
  return {
    open: async (request: HostFileRequest): Promise<void> => {
      const { executionHost } = request
      if (!options.isFocused()) {
        throw new Error(`the ${options.noun} page is not focused`)
      }
      const client = options.readClient()
      if (!client) {
        throw new Error(`no desktop connection to download the ${options.noun} from`)
      }
      const basename = safeStageBasename(hostFileRequestPath(request))
      const token = clientToken(client)
      const generation = client.getGeneration?.()
      current?.abort()
      const controller = new AbortController()
      current = controller
      if (options.beforeDownload) {
        await options.beforeDownload(request)
        if (controller.signal.aborted || !options.isFocused()) {
          throw new Error(`the ${options.noun} open was cancelled`)
        }
      }
      const scoped = executionHost ? scopeRpcClientToExecutionHost(client, executionHost) : client
      if ('attachmentPath' in request) {
        clearCachedHandoff(options.folder)
        const file = new FsFile(freshCacheFolder(options.folder), basename)
        const sink = cacheFileSink(file)
        const uri = await downloadChatAttachment(
          scoped,
          request.attachmentPath,
          sink,
          controller.signal
        ).catch((error: unknown) => {
          sink.dispose()
          throw error instanceof Error && error.message === TEXT_ATTACHMENT_HOST_UPDATE_ERROR
            ? new BridgeNativeVerbRefusedError(options.outdatedHostCode, error.message)
            : error
        })
        if (controller.signal.aborted || !options.isFocused()) {
          discardUnreturnedMediaFile(file)
          throw new Error(`the ${options.noun} open was cancelled`)
        }
        await options.present(uri, file)
        return
      }
      const { target, key, refreshTerminalArtifactSource } = downloads.resolve(
        request,
        scoped,
        () => !controller.signal.aborted && options.isFocused()
      )
      let stagedFile: FsFile | null = null
      let newlyStagedStat: MobileMediaStat | null = null
      const uri = await downloadMobileFileMedia(
        scoped,
        target,
        () => {
          clearCachedHandoff(options.folder)
          stagedFile = new FsFile(freshCacheFolder(options.folder), basename)
          return cacheFileSink(stagedFile)
        },
        controller.signal,
        () => {},
        {
          allowEmpty: options.allowEmpty,
          reuseCached: async (stat) => {
            const hit = findReusableCacheEntry(options.folder, token, generation, key, stat)
            if (!hit) {
              return null
            }
            if (hit.sameFolder) {
              stagedFile = hit.entry.file
              return hit.entry.uri
            }
            // Copy locally into this verb's own folder so viewers keep folder confinement and Share URIs survive preview eviction.
            clearCachedHandoff(options.folder)
            const destination = new FsFile(freshCacheFolder(options.folder), basename)
            try {
              await hit.entry.file.copy(destination)
            } catch (error) {
              discardUnreturnedMediaFile(destination)
              // Re-download only when the source was evicted; surface destination errors (e.g. ENOSPC) directly.
              if (!hit.entry.file.exists) {
                return null
              }
              throw error
            }
            if (controller.signal.aborted || !options.isFocused()) {
              discardUnreturnedMediaFile(destination)
              throw new Error(`the ${options.noun} open was cancelled`)
            }
            stagedFile = destination
            newlyStagedStat = stat
            return filePresentationUri(destination)
          },
          onCompletedStat: (stat) => {
            newlyStagedStat = stat
          },
          refreshTerminalArtifactSource
        }
      ).catch((error: unknown) => {
        throw hostFileRefusal(error, options.outdatedHostCode)
      })
      // A page the user left or covered must not have a sheet pop up over whatever came next.
      if (controller.signal.aborted || !options.isFocused()) {
        if (stagedFile && newlyStagedStat !== null) {
          discardUnreturnedMediaFile(stagedFile)
        }
        throw new Error(`the ${options.noun} open was cancelled`)
      }
      if (!stagedFile) {
        throw new Error(`the ${options.noun} could not be staged`)
      }
      if (newlyStagedStat) {
        setCachedHandoff(options.folder, {
          clientId: token,
          clientGeneration: generation,
          key,
          stat: newlyStagedStat,
          uri,
          file: stagedFile
        })
      }
      await options.present(uri, stagedFile)
    },
    cancel: () => current?.abort()
  }
}

function isAppForeground(): boolean {
  return AppState.currentState !== 'background' && AppState.currentState !== 'inactive'
}

// A replaced, closed, covered or backgrounded shell must not have a viewer or sheet pop up over whatever screen comes next.
export function useNativeHostFileHandoff<Handoff extends { dispose: () => void }>(
  hostId: string,
  sessionId: string | null,
  create: (readClient: () => RpcClient | null, isFocused: () => boolean) => Handoff
): Handoff {
  const { client } = useHostClient(hostId)
  const navigation = useNavigation()
  const clientRef = useRef(client)
  useLayoutEffect(() => {
    clientRef.current = client
  }, [client])
  // `create` is module-level, so a new handoff comes only with a new page session.
  const handoff = useMemo(
    () =>
      recomputeOn([sessionId], () =>
        create(
          () => clientRef.current,
          () => navigation.isFocused() && isAppForeground()
        )
      ),
    [create, navigation, sessionId]
  )
  useFocusEffect(useCallback(() => () => handoff.dispose(), [handoff]))
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        handoff.dispose()
      }
    })
    return () => subscription.remove()
  }, [handoff])
  return handoff
}
