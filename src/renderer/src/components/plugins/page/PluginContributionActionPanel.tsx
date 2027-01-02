import type { PluginHostPanel } from '#shared/plugins/plugin-list-entry'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { Button } from '../../ui/button'
import { openPluginPage } from '../pages/plugin-pages'
import { pluginPanelUnavailableReason } from './plugin-contribution-action-availability'

/** Leaves Settings for the workspace it came from and reveals the panel there. */
export function openPluginPanelFromSettings(
  panel: Pick<PluginHostPanel, 'tabKey' | 'placement'>
): void {
  if (panel.placement === 'page') {
    void openPluginPage(panel.tabKey)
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
  const page = panel.placement === 'page'
  const unavailableReason = useAppStore((state) =>
    page ? null : pluginPanelUnavailableReason(state)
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
        aria-label={
          page
            ? t(
                'auto.components.settings.PluginContributionActionPanel.openPageName',
                'Open page: {{value0}}',
                { value0: panel.title }
              )
            : t(
                'auto.components.settings.PluginContributionActionPanel.openName',
                'Open panel: {{value0}}',
                { value0: panel.title }
              )
        }
        onClick={() => openPluginPanelFromSettings(panel)}
      >
        {page
          ? t('auto.components.settings.PluginContributionActionPanel.openPage', 'Open page')
          : t('auto.components.settings.PluginContributionActionPanel.open', 'Open panel')}
      </Button>
    </span>
  )
}
