import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'

export function unifiedSidebarMode(
  settings: GlobalSettings
): EventProps<'unified_sidebar_changed'>['mode'] {
  if (settings.experimentalUnifiedSidebar !== true) {
    return 'off'
  }
  if (settings.unifiedSidebarIntro === 'preview') {
    return 'preview'
  }
  return showsThreadListOnly(settings) ? 'threads' : 'workspaces'
}
