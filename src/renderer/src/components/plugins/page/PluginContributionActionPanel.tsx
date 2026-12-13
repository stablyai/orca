import type { PluginHostPanel } from '../../../../../shared/plugins/plugin-list-entry'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { Button } from '../../ui/button'
import { pluginPanelUnavailableReason } from './plugin-contribution-action-availability'
import { openPluginRailPage } from '@/components/app-rail/app-rail-destinations'

/** Leaves Settings for the panel's page, or for the workspace it came from to reveal the panel there. */
export function openPluginPanelFromSettings(
  panel: Pick<PluginHostPanel, 'tabKey' | 'placement'>
): void {
  if (panel.placement === 'left-navigation') {
    // Settings closes only when it is the view on screen (this also runs on the Plugins page), after its discard check.
    void openPluginRailPage(panel.tabKey)
    return
  }
  const state = useAppStore.getState()
  // Why re-check: the store may have moved on since this rendered.
  if (pluginPanelUnavailableReason(state)) {
    return
  }
  state.closeSettingsPage()
  state.setRightSidebarTab(panel.tabKey)
  state.setRightSidebarOpen(true)
}

export function PluginContributionActionPanel({
  panel
}: {
  panel: PluginHostPanel
}): React.JSX.Element {
  const t = useTranslate()
  const unavailableReason = useAppStore((state) =>
    panel.placement === 'left-navigation' ? null : pluginPanelUnavailableReason(state)
  )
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
