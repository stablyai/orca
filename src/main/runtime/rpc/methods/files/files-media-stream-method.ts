import { filePreviewForPath, streamsPreviewByRange } from '#shared/file-preview/file-preview-kind'
import { MediaStreamFile } from '#shared/rpc-contract/filesystem/files-media-stream-params'
import { runtimeMediaStreams, type RuntimeMediaSource } from '../../../files/runtime-media-streams'
import { defineMethod, notShared } from '../../core'

/** Opens audio or video for HTTP range playback, under the same checks as `files.stat` and `files.readChunk`. */
export const FILE_MEDIA_STREAM_METHOD = defineMethod({
  name: 'files.openMediaStream',
  ...notShared('workspace'),
  // The URL outlives this call, so only the owner's own page may hold one; others keep chunk reads.
  callers: { phone: 'refused', teammate: 'refused' },
  params: MediaStreamFile,
  handler: async (params, { runtime, clientId, pairedDeviceId, signal }) => {
    const { worktree } = params
    const path = 'grantId' in params ? params.absolutePath : params.relativePath
    const preview = filePreviewForPath(path)
    if (!clientId || !preview || !streamsPreviewByRange(preview)) {
      throw new Error('media_stream_unavailable')
    }
    const source: RuntimeMediaSource =
      'grantId' in params
        ? {
            stat: () => runtime.statTerminalArtifact(worktree, params.grantId, path, clientId),
            readChunk: (offset, length) =>
              runtime.readTerminalArtifactChunk(
                worktree,
                params.grantId,
                path,
                offset,
                length,
                clientId
              )
          }
        : {
            stat: () => runtime.statRuntimeFile(worktree, path, { allowProjectFolderLinks: true }),
            readChunk: (offset, length) =>
              runtime.readFileExplorerChunk(worktree, path, offset, length, {
                allowProjectFolderLinks: true
              })
          }
    return runtimeMediaStreams.open({
      clientId,
      deviceId: pairedDeviceId ?? clientId,
      signal,
      key: `${worktree}\0${path}`,
      mimeType: preview.mimeType,
      source
    })
  }
})
