import { PLUGIN_HOST_API } from '#shared/plugins/workers/plugin-host-api'
import type { PluginUsageProviderPatch } from '#shared/plugins/contributions/plugin-usage-provider-contribution'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'

/** The calling plugin's usage providers; false when it declares no provider with that id. */
export type PluginUsageProviderServices = {
  update(pluginId: string, providerId: string, patch: PluginUsageProviderPatch): boolean
}

const api = PLUGIN_HOST_API

export const PLUGIN_USAGE_PROVIDER_HANDLERS = {
  'usageProvider.update': bind(
    api['usageProvider.update'],
    async ({ id, ...patch }, { pluginId, services }) => {
      if (!services.usageProviders) {
        throw new PluginHostCallError('unavailable', 'this Orca has no usage provider roster')
      }
      if (!services.usageProviders.update(pluginId, id, patch)) {
        throw new PluginHostCallError(
          'invalid_params',
          `id: no contributes.usageProviders entry is named ${id}`
        )
      }
      return { ok: true as const }
    }
  )
} satisfies Record<string, BoundPluginHostMethod>
