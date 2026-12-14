import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'

export const PLUGIN_APPEARANCE_SELECTION_HANDLERS = {
  'appearance.selectTheme': bind(
    PLUGIN_HOST_API['appearance.selectTheme'],
    async (params, { services, scope }) => {
      if (!services.appearance) {
        throw new PluginHostCallError('unavailable', 'desktop appearance service is unavailable')
      }
      return services.appearance.selectTheme(params, scope)
    }
  )
} satisfies Record<string, BoundPluginHostMethod>
