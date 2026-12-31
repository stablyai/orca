import { SERVER_UNSAVED_FILES_METHOD } from '#shared/remote-runtime/host-catalog/server-unsaved-files'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { ServerUnsavedFilesParams } from '#shared/rpc-contract/host-management/server-unsaved-files-params'
import { defineMethod } from '../../core'

export const SERVER_UNSAVED_FILES_METHODS = [
  defineMethod({
    name: SERVER_UNSAVED_FILES_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ServerUnsavedFilesParams,
    handler: async (
      { environmentId },
      { runtime }
    ): Promise<RpcResultByMethod[typeof SERVER_UNSAVED_FILES_METHOD]> => {
      const { overlay } = runtime.parts.layout.remoteServerLayouts.partitions
      return { count: (await overlay.listUnsavedFiles(environmentId)).length }
    }
  })
]
