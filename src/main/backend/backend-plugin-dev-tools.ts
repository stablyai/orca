import { PluginCliError } from '#shared/plugins/approval/plugin-cli-approval'
import { listPluginsForClients } from '../plugins/discovery/plugin-client-list'
import type { PluginDevAction } from '../plugins/plugin-desktop-snapshot'
import type { PluginService } from '../plugins/plugin-service'
import type { PluginViewDesktop } from '../plugins/view/plugin-view-desktop'
import { resolvePluginViewLive } from '../plugins/view/plugin-view-target'
import type { PluginDesktopCall } from './backend-plugin-desktop'

export function pluginDevTools(service: PluginService, call: PluginDesktopCall): PluginViewDesktop {
  async function request<T>(action: PluginDevAction): Promise<T> {
    const { pluginKey } = action.params
    if (action.method !== 'shotReplay') {
      await resolvePluginViewLive(
        {
          list: () => listPluginsForClients(service),
          findValidPlugin: (key) => service.findValidPlugin(key)
        },
        pluginKey
      )
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The private desktop host returns the selected PluginViewDesktop method's result.
    const reply = (await call(action)) as
      | { result: T }
      | { failure: Pick<PluginCliError, 'code' | 'message' | 'data'> }
    if ('failure' in reply) {
      const { code, message, data } = reply.failure
      throw new PluginCliError(code, message, data)
    }
    return reply.result
  }
  return {
    open: (params) => request({ kind: 'dev', method: 'open', params }),
    shot: (params) => request({ kind: 'dev', method: 'shot', params }),
    shotEditor: (params) => request({ kind: 'dev', method: 'shotEditor', params }),
    shotChrome: (params) => request({ kind: 'dev', method: 'shotChrome', params }),
    shotReplay: (params) => request({ kind: 'dev', method: 'shotReplay', params })
  }
}
