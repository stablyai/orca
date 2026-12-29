import { filePreviewForPath, streamsPreviewByRange } from '#shared/file-preview/file-preview-kind'
import { FileOpen } from '#shared/rpc-contract/filesystem/files-target-params'
import { runtimeMediaStreams } from '../../../files/runtime-media-streams'
import { defineMethod, notShared } from '../../core'

/** Opens workspace audio or video for HTTP range playback. */
export const FILE_MEDIA_STREAM_METHOD = defineMethod({
  name: 'files.openMediaStream',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: FileOpen,
  handler: async (params, { runtime, clientId, pairedDeviceId, deviceSelf, signal }) => {
    const { worktree, relativePath: path } = params
    const preview = filePreviewForPath(path)
    const isStillPaired = deviceSelf?.isStillPaired
    if (
      !clientId ||
      !pairedDeviceId ||
      !isStillPaired ||
      !preview ||
      !streamsPreviewByRange(preview)
    ) {
      throw new Error('media_stream_unavailable')
    }
    return runtimeMediaStreams.open({
      clientId,
      deviceId: pairedDeviceId,
      signal,
      key: `${worktree}\0${path}`,
      mimeType: preview.mimeType,
      source: {
        stat: async () => {
          // A player can keep reading without another RPC to pick up a registry edit.
          if (!isStillPaired()) {
            throw new Error('media_stream_revoked')
          }
          return runtime.statRuntimeFile(worktree, path, { allowProjectFolderLinks: true })
        },
        readChunk: (offset, length) =>
          runtime.readFileExplorerChunk(worktree, path, offset, length, {
            allowProjectFolderLinks: true
          })
      }
    })
  }
})
