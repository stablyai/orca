import { defineMethod } from '../../../core'
import { JjWorkspaceParams } from '../../../../../../shared/rpc-contract/source-control/jj-params'

export const JJ_METHODS = [
  defineMethod({
    name: 'jj.workspaceState',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: JjWorkspaceParams,
    handler: async (params, { runtime, signal }) =>
      runtime.getRuntimeJjWorkspaceState(params.worktree, signal)
  }),
  // Writes to the jj repo, like `jj st` would; a separate method so a state read can never do so.
  defineMethod({
    name: 'jj.refreshWorkspace',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: JjWorkspaceParams,
    handler: async (params, { runtime, signal }) =>
      runtime.refreshRuntimeJjWorkspace(params.worktree, signal)
  })
]
