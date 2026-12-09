import { WorktreeSleepParams } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { defineLayoutWriteMethod } from '../../layout-write-method'

export const WORKTREE_SLEEP_METHOD = defineLayoutWriteMethod({
  name: 'worktree.sleep',
  permission: 'workspace',
  share: 'not-shared',
  params: WorktreeSleepParams,
  // Sleep owns each workspace queue; do not queue twice. Answer on acceptance because phones ignore replies and sleep may outlast timeout.
  handler: async (params, { runtime, clientKind }) =>
    runtime.sleepManagedWorktree(params.worktree, {
      replyOnAcceptance: clientKind === 'mobile',
      markChatsAsleep: params.markChatsAsleep !== false,
      ...(params.afterCallerTurn ? { afterCallerTurn: params.afterCallerTurn } : {}),
      ...(params.force ? { force: true } : {})
    })
})
