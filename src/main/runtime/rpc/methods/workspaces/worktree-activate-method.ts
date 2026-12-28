import { defineMethod, notShared } from '../../core'
import { WorktreeActivate } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { resolveRuntimeNavigationTarget } from '../../../../../shared/remote-runtime/session-graph/runtime-navigation'

export const WORKTREE_ACTIVATE_METHOD = defineMethod({
  name: 'worktree.activate',
  ...notShared('workspace'),
  callers: {
    phone: 'execution-host',
    teammate: { class: 'scoped', hostWindow: 'callerNavigation' }
  },
  params: WorktreeActivate,
  handler: async (params, { runtime, clientKind, callerScope, plugin, signal }) =>
    runtime.parts.workspaces.activateManagedWorktree(params.worktree, {
      reader: callerScope,
      notifyClients: params.notifyClients !== false,
      clientKind,
      plugin,
      signal,
      navigation: resolveRuntimeNavigationTarget({
        navigation: params.navigation,
        notifyClients: params.notifyClients,
        clientKind,
        defaultTarget: 'host'
      })
    })
})
