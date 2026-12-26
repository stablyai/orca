import {
  SERVER_UNSAVED_FILES_METHOD,
  type ServerUnsavedFilesResult
} from '../../../../../shared/remote-runtime/host-catalog/server-unsaved-files'
import { ServerUnsavedFilesParams } from '../../../../../shared/rpc-contract/host-management/server-unsaved-files-params'
import { defineMethod } from '../../core'

export const SERVER_UNSAVED_FILES_METHODS = [
  defineMethod({
    name: SERVER_UNSAVED_FILES_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ServerUnsavedFilesParams,
    handler: async ({ environmentId }, { runtime }): Promise<ServerUnsavedFilesResult> => ({
      count: (await runtime.remoteServerLayouts.partitions.overlay.listUnsavedFiles(environmentId))
        .length
    })
  })
]
