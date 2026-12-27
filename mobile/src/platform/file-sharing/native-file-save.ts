import { Directory, File, Paths } from 'expo-file-system'
import { randomUUID } from 'expo-crypto'
import { requireNativeModule } from 'expo-modules-core'
import { Platform } from 'react-native'
import { isPosixAbsolutePath } from '../../../../src/shared/file-access/cross-platform-path'
import {
  fileSaveParamsSchema,
  isPosixFileSaveWorktree
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-file-save'
import { createMobileChatAttachmentReader } from '../../files/attachments/mobile-chat-attachment-read'
import { attachmentTextChunkSchema } from '../../../../src/shared/attachment-text/attachment-text-source'
import {
  downloadMobileFileMedia,
  statMobileMediaTarget,
  type MobileMediaDownloadOptions
} from '../../files/media/mobile-file-media-download'
import { refreshTerminalArtifactSourceAfterGrantFailure } from '../../files/terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  cacheFileSink,
  downloadChatAttachment,
  safeStageBasename
} from '../host-file-handoff/native-host-file-handoff'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'

type SystemFileSave = {
  exportFile(uri: string): Promise<boolean>
  stageDownload(uri: string, mime: string): Promise<string>
  finishDownload(uri: string, publish: boolean): Promise<void>
  copyToDocument(uri: string, target: string): Promise<void>
}

async function publishFile(file: File, signal: AbortSignal): Promise<boolean> {
  const mime = file.type || 'application/octet-stream'
  const native = requireNativeModule<SystemFileSave>('OrcaMobileWebShell')
  if (Platform.OS === 'ios') {
    return native.exportFile(file.uri)
  }
  if (Number(Platform.Version) >= 29) {
    const uri = await native.stageDownload(file.uri, mime)
    const publish = !signal.aborted
    await native.finishDownload(uri, publish)
    return publish
  }
  let directory: Directory
  try {
    directory = await Directory.pickDirectoryAsync()
  } catch (error) {
    if (error instanceof Error && /cancel/i.test(error.message)) {
      return false
    }
    throw error
  }
  signal.throwIfAborted()
  const destination = directory.createFile(file.name, mime)
  try {
    await native.copyToDocument(file.uri, destination.uri)
    signal.throwIfAborted()
    return true
  } catch (error) {
    destination.delete()
    throw error
  }
}

export function createNativeFileSaver(
  readClient: () => RpcClient | null,
  isFocused: () => boolean
) {
  let active: AbortController | null = null
  let systemPicker = false
  const cancel = () => active?.abort()
  return {
    dispose: () => {
      if (!systemPicker) {
        cancel()
      }
    },
    async serve(params: unknown) {
      const request = fileSaveParamsSchema.parse(params)
      if (request.action === 'cancel') {
        cancel()
        return {}
      }
      const client = readClient()
      if (!client || !isFocused()) {
        throw new Error('This file is not available. Reconnect and try again.')
      }
      const scoped = request.executionHost
        ? scopeRpcClientToExecutionHost(client, request.executionHost)
        : client
      if (request.action === 'stat' && 'attachmentPath' in request) {
        const read = createMobileChatAttachmentReader(scoped)
        const { size } = attachmentTextChunkSchema.parse(
          await read({ path: request.attachmentPath, offset: 0, length: 1 })
        )
        return { size }
      }
      const target =
        'attachmentPath' in request
          ? null
          : 'absolutePath' in request
            ? {
                source: 'terminalArtifact' as const,
                artifact: { ...request, source: 'terminalArtifact' as const }
              }
            : request
      const generation = scoped.getGeneration?.()
      const connectedAt = scoped.getLastConnectedAt()
      const isConnected = () =>
        scoped.getState() === 'connected' &&
        scoped.getGeneration?.() === generation &&
        scoped.getLastConnectedAt() === connectedAt
      const refreshTerminalArtifactSource: MobileMediaDownloadOptions['refreshTerminalArtifactSource'] =
        (artifact, refusal, signal) =>
          refreshTerminalArtifactSourceAfterGrantFailure(scoped, artifact, refusal, {
            signal,
            isCurrent: () => isConnected() && isFocused()
          })
      if (request.action === 'stat' && target) {
        const { stat } = await statMobileMediaTarget(
          scoped,
          target,
          { failWhenDisconnected: true, timeoutMs: 15_000 },
          refreshTerminalArtifactSource
        )
        return stat.isDirectory ? {} : { size: stat.size }
      }
      if (active) {
        throw new Error('Another file is still being saved.')
      }
      const controller = new AbortController()
      const { signal } = controller
      active = controller
      let file: File | undefined
      let directory: Directory | undefined
      try {
        const basename =
          'attachmentPath' in request
            ? safeStageBasename(request.attachmentPath)
            : 'absolutePath' in request
              ? safeStageBasename(request.absolutePath, isPosixAbsolutePath(request.absolutePath))
              : safeStageBasename(request.relativePath, isPosixFileSaveWorktree(request.worktreeId))
        const makeSink = () => {
          directory = new Directory(Paths.cache, 'orca-file-save', randomUUID())
          directory.create({ intermediates: true })
          file = new File(directory, basename)
          return cacheFileSink(file)
        }
        if ('attachmentPath' in request) {
          const sink = makeSink()
          try {
            await downloadChatAttachment(scoped, request.attachmentPath, sink, signal)
          } catch (error) {
            sink.dispose()
            throw error
          }
        } else if (target) {
          const assertConnected = () => {
            if (!isConnected()) {
              throw new Error('Connection changed while saving the file.')
            }
          }
          await downloadMobileFileMedia(scoped, target, makeSink, signal, () => {}, {
            allowEmpty: true,
            emptyMessage: 'This file is unavailable.',
            maxBytes: Number.POSITIVE_INFINITY,
            onChunk: assertConnected,
            beforeFinish: assertConnected,
            refreshTerminalArtifactSource
          })
        }
        if (signal.aborted || !isFocused() || !file) {
          return { saved: false }
        }
        systemPicker = Platform.OS === 'ios' || Number(Platform.Version) < 29
        return { saved: await publishFile(file, signal) }
      } catch (error) {
        if (signal.aborted) {
          return { saved: false }
        }
        throw error
      } finally {
        if (directory?.exists) {
          try {
            directory.delete()
          } catch {
            /* cache reclaim can retry */
          }
        }
        systemPicker = false
        active = null
      }
    }
  }
}
