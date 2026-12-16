import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'

const api = PLUGIN_HOST_API

export const PLUGIN_PANEL_TOAST_HANDLERS = {
  'panel.toast': bind(
    api['panel.toast'],
    async (params, { pluginId, services, scope, surface }) => {
      const panel = scope.panel
      if (surface !== 'panel' || !panel) {
        throw new PluginHostCallError('not_permitted', 'only an open panel can show its own toast')
      }
      if (!services.renderer) {
        return { shown: false }
      }
      if (!scope.panelFrameInstanceId) {
        return { shown: false }
      }
      return services.renderer.toastPanel({
        pluginKey: pluginId,
        panelId: panel.contributionId,
        panelInstanceId: scope.panelFrameInstanceId,
        toast: params,
        ...(scope.callerWebContentsId === undefined
          ? {}
          : { callerWebContentsId: scope.callerWebContentsId })
      })
    }
  )
} satisfies Record<string, BoundPluginHostMethod>
