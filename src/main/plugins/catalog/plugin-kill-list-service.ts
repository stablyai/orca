import {
  findKilledPlugin,
  pluginKillListSchema,
  type PluginKillList,
  type PluginKillListEntry
} from '#shared/plugins/catalog/plugin-kill-list'
import { PluginPublishedList, type PluginPublishedListKind } from './plugin-published-list'

export const PLUGIN_KILL_LIST: PluginPublishedListKind<PluginKillList> = {
  label: 'plugin kill list',
  url: 'https://orca.dev/plugins/kill-list.json',
  fileName: 'plugin-kill-list.json',
  schema: pluginKillListSchema
}

export class PluginKillListService extends PluginPublishedList<PluginKillList> {
  constructor(pluginsDataDir: string) {
    super(PLUGIN_KILL_LIST, pluginsDataDir)
  }

  find(pluginKey: string): PluginKillListEntry | null {
    return this.list ? findKilledPlugin(this.list, pluginKey) : null
  }

  reason(pluginKey: string): string | null {
    return this.find(pluginKey)?.reason ?? null
  }
}
