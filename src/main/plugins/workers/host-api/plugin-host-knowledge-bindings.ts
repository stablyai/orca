import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import {
  bind,
  type BoundPluginHostMethod,
  type PluginHostMethodContext
} from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'

async function invoke(
  ctx: PluginHostMethodContext,
  method: string,
  params: unknown
): Promise<unknown> {
  const runtime = ctx.services.runtimeRpc
  if (!runtime) {
    throw new PluginHostCallError('unavailable', 'Knowledge is unavailable on this Orca host')
  }
  ctx.scope.assertActive()
  const workspace = await ctx.services.resolveActiveWorktreeContext()
  if (!workspace) {
    throw new PluginHostCallError('unavailable', 'Open a bot to configure or browse Knowledge')
  }
  const output = await runtime(
    method,
    { workspaceId: workspace.worktreeId, input: params },
    {
      signal: ctx.scope.signal,
      beforeEffect: () => ctx.scope.assertActive(),
      plugin: { key: ctx.pluginId, name: ctx.scope.pluginName ?? ctx.pluginId }
    }
  )
  ctx.scope.assertActive()
  return output
}

export const PLUGIN_KNOWLEDGE_HANDLERS = {
  'knowledge.context': bind(PLUGIN_HOST_API['knowledge.context'], async (_params, ctx) =>
    PLUGIN_HOST_API['knowledge.context'].result.parse(
      await invoke(ctx, 'bots.knowledge.context', null)
    )
  ),
  'knowledge.configure': bind(PLUGIN_HOST_API['knowledge.configure'], async (params, ctx) =>
    PLUGIN_HOST_API['knowledge.configure'].result.parse(
      await invoke(ctx, 'bots.knowledge.configure', params)
    )
  ),
  'knowledge.query': bind(PLUGIN_HOST_API['knowledge.query'], async (params, ctx) =>
    PLUGIN_HOST_API['knowledge.query'].result.parse(
      await invoke(ctx, 'bots.knowledge.query', params)
    )
  )
} satisfies Record<string, BoundPluginHostMethod>
