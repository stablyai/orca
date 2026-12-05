import type { PluginPanelContribution } from '../../../shared/plugins/contributions/plugin-panel-contribution'
import type { PluginHostPanel } from '../../../shared/plugins/plugin-list-entry'

/** Sent only for a tab panel, so a sidebar panel's entry is what older clients already read;
 *  `scope` only when that tab panel works on a workspace, since any other panel ignores it. */
export function projectPluginPanelPlacement(
  panel: Pick<PluginPanelContribution, 'location' | 'scope'>
): Pick<PluginHostPanel, 'location' | 'scope'> {
  if (panel.location !== 'tab') {
    return {}
  }
  return { location: 'tab', ...(panel.scope === 'workspace' ? { scope: 'workspace' } : {}) }
}
