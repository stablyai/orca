import type { PluginCliError } from '#shared/plugins/approval/plugin-cli-approval'
import type { PluginDevAction } from '../plugin-desktop-snapshot'
import type { PluginService } from '../plugin-service'
import type { PluginViewDesktop } from './plugin-view-desktop'

export function pluginDevTools(
  service: PluginService,
  call: (action: PluginDevAction) => Promise<unknown>
): PluginViewDesktop {
  async function request<T>(action: PluginDevAction): Promise<T> {
    const { pluginKey } = action.params
    if (action.method !== 'shotReplay') {
      const [{ listPluginsForClients }, { resolvePluginViewLive }] = await Promise.all([
        import('../discovery/plugin-client-list'),
        import('./plugin-view-target')
      ])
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
      const { PluginCliError } = await import('#shared/plugins/approval/plugin-cli-approval')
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
