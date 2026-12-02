import { shareFile } from '../../../modules/orca-mobile-web-shell/src/index'
import {
  artifactShareParamsSchema,
  fileShareParamsSchema,
  type BridgeArtifactShareParams,
  type BridgeFileShareParams
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  createNativeHostFileHandoff,
  useNativeHostFileHandoff
} from '../host-file-handoff/native-host-file-handoff'

// Android's share intent needs a type; iOS reads it from the file's extension.
const UNKNOWN_FILE_MIME = 'application/octet-stream'

// Serves native.file.share and native.artifact.share: the system share sheet (Save to Files on iOS) for
// any workspace file, or a granted host file outside every workspace, up to the download cap.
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
    present: (uri, file) => shareFile(uri, file.type || UNKNOWN_FILE_MIME)
  })
  // One handoff for both verbs: a newer share of either kind abandons the older download.
  const run = async (
    request:
      | ({ action: 'open' } & (BridgeFileShareParams | BridgeArtifactShareParams))
      | { action: 'cancel' }
  ): Promise<Record<string, never>> => {
    if (request.action === 'open') {
      const { action: _open, ...file } = request
      await handoff.open(file)
    } else {
      handoff.cancel()
    }
    return {}
  }
  return {
    serve: (params: unknown) => run(fileShareParamsSchema.parse(params)),
    serveArtifact: (params: unknown) => run(artifactShareParamsSchema.parse(params)),
    dispose: handoff.cancel
  }
}

export function useNativeFileSharer(hostId: string, sessionId: string | null) {
  return useNativeHostFileHandoff(hostId, sessionId, createNativeFileSharer)
}
