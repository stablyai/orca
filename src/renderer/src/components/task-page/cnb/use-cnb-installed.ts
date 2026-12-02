import {
  usePluginListDerived,
  isLivePlugin
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { CNB_TASK_PLUGIN_KEY } from '../../../../../shared/work-items/cnb-issue-page'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
function hasCnb(plugins: readonly PluginHostListEntry[]) {
  return plugins.some((p) => p.pluginKey === CNB_TASK_PLUGIN_KEY && isLivePlugin(p))
}
export function useCnbInstalled() {
  return usePluginListDerived(hasCnb) && !!window.api.plugins?.cnbNativeTasks
}
