import { defineMethod, defineStreamingMethod, notShared } from '../../core'
import {
  FileReadStream,
  FileReadStreamAck
} from '../../../../../shared/rpc-contract/filesystem/files-params'
import { TerminalArtifactFileStream } from '../../../../../shared/rpc-contract/filesystem/files-terminal-artifact-params'
import { MEDIA_FILE_STREAM_ACK_METHOD } from '../../../../../shared/file-content/media-file-stream'
import { ackFileReadStream, streamFileRead } from './file-read-stream'

export const FILE_READ_STREAM_METHODS = [
  defineStreamingMethod({
    name: 'files.readStream',
    ...notShared('workspace'),
    params: FileReadStream,
    handler: async (params, context, emit) => {
      const { runtime } = context
      const { worktree, relativePath } = params
      const links = { allowProjectFolderLinks: true }
      await streamFileRead(
        context,
        params,
        {
          stat: () => runtime.statRuntimeFile(worktree, relativePath, links),
          readChunk: (offset, length) =>
            runtime.readFileExplorerChunk(worktree, relativePath, offset, length, links)
        },
        emit
      )
    }
  }),
  defineStreamingMethod({
    name: 'files.readTerminalArtifactStream',
    ...notShared('workspace'),
    params: TerminalArtifactFileStream,
    handler: async (params, context, emit) => {
      const { runtime, clientId } = context
      const { worktree, grantId, absolutePath } = params
      await streamFileRead(
        context,
        params,
        {
          stat: () => runtime.statTerminalArtifact(worktree, grantId, absolutePath, clientId),
          readChunk: (offset, length) =>
            runtime.readTerminalArtifactChunk(
              worktree,
              grantId,
              absolutePath,
              offset,
              length,
              clientId
            )
        },
        emit
      )
    }
  }),
  defineMethod({
    name: MEDIA_FILE_STREAM_ACK_METHOD,
    ...notShared('workspace'),
    params: FileReadStreamAck,
    handler: async (params, context) => ackFileReadStream(context, params)
  })
]
