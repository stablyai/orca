import type { PluginHostListEntry, PluginPhoneListEntry } from '#shared/plugins/plugin-list-entry'
import { pluginExecutionShowsOnMobile } from '#shared/plugins/manifest/plugin-panel-mobile'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { defineMethod, notShared } from '../../core'
import { listIdlePluginsForRpc } from './plugin-rpc-slots'

/** A phone hears only of the panels it may open, and only what its Plugins screen draws. */
function phoneListing(entries: PluginHostListEntry[]): PluginPhoneListEntry[] {
  return entries.flatMap(({ pluginKey, name, status, panels, execution }) => {
    const shown = pluginExecutionShowsOnMobile(execution)
      ? panels.filter((panel) => panel.mobile === true)
      : []
    const listed = shown.map(({ id, title }) => ({ id, title, mobile: true as const }))
    return listed.length === 0 ? [] : [{ pluginKey, name, status, panels: listed }]
  })
}

/** Lightweight `plugins.list` group registered ahead of `plugins.*` so disabled/idle listings avoid loading plugin RPC modules. */
export const PLUGIN_LIST_METHODS = [
  defineMethod({
    name: 'plugins.list',
    ...notShared('workspace'),
    // Plugins and their workers run on the desktop, so a phone asks the desktop it relays through.
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: null,
    handler: async (_params, context): Promise<RpcResultByMethod['plugins.list']> => {
      const entries =
        (await listIdlePluginsForRpc()) ?? (await (await import('./plugins')).listPluginsForRpc())
      return context.callerScope?.kind === 'mobile' ? phoneListing(entries) : entries
    }
  })
]
