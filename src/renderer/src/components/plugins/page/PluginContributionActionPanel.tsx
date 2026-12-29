import type { PluginHostPanel } from '#shared/plugins/plugin-list-entry'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { requestPluginPanelFocus } from '@/lib/plugins/panels/plugin-panel-focus-request'
import { Button } from '../../ui/button'
import { pluginPanelUnavailableReason } from './plugin-contribution-action-availability'

/** Leaves Settings for the workspace it came from and reveals the panel there. */
export function openPluginPanelFromSettings(panel: Pick<PluginHostPanel, 'tabKey'>): void {
  const state = useAppStore.getState()
  // Why re-check: the store may have moved on since this rendered.
  if (pluginPanelUnavailableReason(state)) {
    return
  }
  state.closeSettingsPage()
  state.setRightSidebarTab(panel.tabKey)
  state.setRightSidebarOpen(true)
  requestPluginPanelFocus(panel.tabKey)
}

export function PluginContributionActionPanel({
  panel
}: {
  panel: PluginHostPanel
}): React.JSX.Element {
  const t = useTranslate()
  const unavailableReason = useAppStore((state) => pluginPanelUnavailableReason(state))
  return (
    <span className="flex items-center gap-2">
      {unavailableReason ? (
        <span className="text-xs text-muted-foreground">{unavailableReason}</span>
      ) : null}
      <Button
        variant="outline"
        size="xs"
        disabled={unavailableReason !== null}
        aria-label={t(
          'auto.components.settings.PluginContributionActionPanel.openName',
          'Open panel: {{value0}}',
          { value0: panel.title }
        )}
        onClick={() => openPluginPanelFromSettings(panel)}
      >
        {t('auto.components.settings.PluginContributionActionPanel.open', 'Open panel')}
      </Button>
    </span>
  )
}
