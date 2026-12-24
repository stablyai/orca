import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import type { PluginWorkspaceItem } from '../../../../shared/plugins/contributions/plugin-workspace-item-contribution'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'

/** Validates provider ownership and plugin-owned commands before updating sidebar items. */
export type PluginWorkspaceItemsServices = {
  set(
    pluginId: string,
    workspaceId: string,
    providerId: string | undefined,
    items: readonly PluginWorkspaceItem[]
  ): { ok: true } | { ok: false; code: 'invalid_params' | 'rate_limited'; message: string }
}

const api = PLUGIN_HOST_API

export const PLUGIN_WORKSPACE_ITEMS_HANDLERS = {
  'workspace.setItems': bind(
    api['workspace.setItems'],
    async ({ workspaceId, providerId, items }, { pluginId, services }) => {
      if (!services.workspaceItems) {
        throw new PluginHostCallError('unavailable', 'this Orca has no workspace sidebar')
      }
      const outcome = services.workspaceItems.set(pluginId, workspaceId, providerId, items)
      if (!outcome.ok) {
        throw new PluginHostCallError(outcome.code, outcome.message)
      }
      return { ok: true as const }
    }
  )
} satisfies Record<string, BoundPluginHostMethod>
