import { createElement } from 'react'
import type React from 'react'
import type { PluginHostPanel } from '../../../../../shared/plugins/plugin-list-entry'
import { resolvePluginPanelIcon } from '../../right-sidebar/plugin-panels/plugin-panel-activity-items'

/** A panel's icon wherever a tab panel is offered or shown: the + menu, its search and the tab. */
export function PluginPanelGlyph({
  panel,
  className
}: {
  panel: Pick<PluginHostPanel, 'icon' | 'iconPath'> | undefined
  className?: string
}): React.JSX.Element {
  // Why createElement: the glyph is one of a fixed, cached set picked by name, not a new component.
  return createElement(resolvePluginPanelIcon(panel?.icon, panel?.iconPath), { className })
}
