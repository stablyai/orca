import type { PluginHostPanel } from '../../../../../shared/plugins/plugin-list-entry'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { Button } from '../../ui/button'
import { pluginPanelUnavailableReason } from './plugin-contribution-action-availability'
import { showPluginPanel } from '@/lib/plugins/panels/show-plugin-panel'

/** Leaves Settings for the workspace it came from and reveals the panel there. */
export function openPluginPanelFromSettings(
  panel: Pick<PluginHostPanel, 'tabKey' | 'title' | 'placement'>
): void {
  const state = useAppStore.getState()
  // Why re-check: the store may have moved on since this rendered.
  if (pluginPanelUnavailableReason(state)) {
    return
  }
  void showPluginPanel(panel)
}

export function PluginContributionActionPanel({
  panel
}: {
  panel: PluginHostPanel
}): React.JSX.Element {
  const t = useTranslate()
  const unavailableReason = useAppStoreFields(
    [
      'previousViewBeforeSettings',
      'activeWorktreeId',
      'activePendingCreationId',
      'pendingWorktreeCreations'
    ],
    pluginPanelUnavailableReason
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
