import { WorktreeSleepParams } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { defineLayoutWriteMethod } from '../../layout-write-method'

export const WORKTREE_SLEEP_METHOD = defineLayoutWriteMethod({
  name: 'worktree.sleep',
  permission: 'workspace',
  share: 'not-shared',
  callers: {
    phone: 'execution-host',
    teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'hostList' }
  },
  params: WorktreeSleepParams,
  // Sleep owns each workspace queue; do not queue twice. Answer on acceptance because phones ignore replies and sleep may outlast timeout.
  handler: async (params, { runtime, clientKind }) =>
    runtime.parts.workspaces.sleepManagedWorktree(params.worktree, {
      replyOnAcceptance: clientKind === 'mobile',
      markChatsAsleep: params.markChatsAsleep !== false,
      ...(params.hostGone ? { hostGone: true } : {})
    })
})
