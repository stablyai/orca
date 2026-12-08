import { defineMethod, notShared } from '../../core'
import { FileStatMany } from '../../../../../shared/rpc-contract/filesystem/files-params'

/** Batched stat for cloud file sync manifests (one call instead of one per file). */
export const FILE_STAT_MANY_METHODS = [
  defineMethod({
    name: 'files.statMany',
    ...notShared('workspace'),
    params: FileStatMany,
    handler: async (params, { runtime }) =>
      runtime.statManyRuntimeFiles(params.worktree, params.relativePaths)
  })
]
