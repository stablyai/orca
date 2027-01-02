import { SHARE_BY_BOT_FOLDER } from '#shared/bots/sharing/bot-share-rpc-methods'
import { WorktreeSelector } from '#shared/rpc-contract/filesystem/files-target-params'
import { defineMethod } from '../../core'
import { MEMBER_SCOPED } from '../../callers/rpc-method-callers'

export const FILES_LIST_METHODS = [
  defineMethod({
    name: 'files.list',
    permission: 'workspace',
    share: SHARE_BY_BOT_FOLDER,
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: MEMBER_SCOPED
    },
    params: WorktreeSelector,
    handler: async (params, { runtime, signal }) =>
      signal === undefined
        ? runtime.listMobileFiles(params.worktree)
        : runtime.listMobileFiles(params.worktree, { signal })
  })
] as const
