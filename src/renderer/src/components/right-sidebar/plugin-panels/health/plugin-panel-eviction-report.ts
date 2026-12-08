import { pluginPanelTabKeyParts } from '../../../../../../shared/plugins/frames/plugin-tab-key'
import type { PluginPanelEvictionReason } from '../../../../../../shared/plugins/frames/plugin-panel-eviction'

/** Tells main why a kept panel's hidden page closed, for `orca plugin logs`; desktop only. */
export function reportPluginPanelEviction(tabKey: string, reason: PluginPanelEvictionReason): void {
  const parts = pluginPanelTabKeyParts(tabKey)
  const note = window.api?.plugins?.notePanelEvicted
  if (parts && note) {
    note({ ...parts, reason })
  }
}
