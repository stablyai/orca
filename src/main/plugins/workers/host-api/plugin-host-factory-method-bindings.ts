import { z } from 'zod'
import {
  announceFactoryWorkerPane,
  factoryWorkerChatSessions
} from '../../../factory-workers/factory-worker-chat-runtime'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { PLUGIN_HOST_API as api } from '../../../../shared/plugins/workers/plugin-host-api'
import { PluginHostCallError } from './plugin-host-call-scope'
import { bind } from './plugin-host-method-bind'
import {
  pluginHostEffect as effect,
  pluginHostRpc as rpc,
  pluginWorkspaceSelector as workspaceSelector
} from './plugin-host-runtime-call'
import { listPluginProjects, listPluginWorkspaces } from './plugin-host-workspace-list'
import { pluginWorkspaceId } from '../../../../shared/plugins/workers/plugin-host-api-workspace-methods'

const createdTerminal = lazyZodSchema(() =>
  z.object({
    terminal: z.object({ ptyId: z.string().min(1), executionHostId: z.string().optional() })
  })
)

const LOCAL_ONLY = 'worker chat needs a workspace on this computer to be open'

export const PLUGIN_FACTORY_ACTION_HANDLERS = {
  'factory.openWorkerChat': bind(api['factory.openWorkerChat'], async (params, ctx) => {
    const { services, scope } = ctx
    const active = await services.resolveActiveWorktreeContext()
    if (!active) {
      throw new PluginHostCallError('unavailable', LOCAL_ONLY)
    }
    const call = rpc(services)
    const workspaceId = pluginWorkspaceId({
      id: active.worktreeId,
      identityKey: active.identityKey
    })
    // Why: herdr is queried on this machine, so a remote terminal could not attach to that pane.
    const [{ workspaces }, { projects }] = await Promise.all([
      listPluginWorkspaces(call, false),
      listPluginProjects(call)
    ])
    const workspace = workspaces.find((row) => row.id === workspaceId)
    const project = projects.find((row) => row.id === workspace?.projectId)
    const hosts = [workspace?.hostId, project?.hostId]
    if (!workspace || hosts.some((host) => host && host !== 'local')) {
      throw new PluginHostCallError('unavailable', LOCAL_ONLY)
    }
    scope.assertActive()
    const pane = await factoryWorkerChatSessions.open(
      { pluginKey: ctx.pluginId, name: params.name, herdrSession: params.herdrSession ?? null },
      async ({ command, title }) => {
        const { terminal } = createdTerminal.parse(
          await effect(ctx, 'terminal.create', {
            worktree: workspaceSelector(workspaceId),
            command,
            title,
            presentation: 'focused'
          })
        )
        if (terminal.executionHostId && terminal.executionHostId !== 'local') {
          throw new PluginHostCallError('unavailable', LOCAL_ONLY)
        }
        return terminal.ptyId
      }
    )
    announceFactoryWorkerPane(pane)
    return { name: pane.name }
  })
}
