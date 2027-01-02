import { useId } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getInputPaneSearchEntries, getSwipeNavigationSearchEntry } from './input-search'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { isDefaultPrimarySelectionMiddleClickPasteUserAgent } from '@/hooks/clipboard/primary-selection/usePrimarySelectionPaste'
import { useTranslate } from '@/i18n/use-translate'

type InputPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function InputPane({ settings, updateSettings }: InputPaneProps): React.JSX.Element {
  const t = useTranslate()
  const switchId = useId()
  const enabled =
    settings.primarySelectionMiddleClickPaste ??
    isDefaultPrimarySelectionMiddleClickPasteUserAgent()

  const swipeEntry = getSwipeNavigationSearchEntry(t)
  const swipeEnabled = settings.swipeHistoryNavigation !== false

  return (
    <SettingsGroup>
      <SearchableSetting
        title={t(
          'auto.components.settings.InputPane.dc26974909',
          'Middle-click paste from selection'
        )}
        description={t(
          'auto.components.settings.InputPane.db15068196',
          'Uses the Linux selection clipboard or a private buffer elsewhere. On by default on Linux and macOS.'
        )}
        keywords={getInputPaneSearchEntries()[0]?.keywords}
        className="flex items-center justify-between gap-4 py-2"
      >
        <div className="space-y-0.5">
          <Label htmlFor={switchId}>
            {t(
              'auto.components.settings.InputPane.dc26974909',
              'Middle-click paste from selection'
            )}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.InputPane.db15068196',
              'Uses the Linux selection clipboard or a private buffer elsewhere. On by default on Linux and macOS.'
            )}
          </p>
        </div>
        <Switch
          id={switchId}
          aria-label={t(
            'auto.components.settings.InputPane.dc26974909',
            'Middle-click paste from selection'
          )}
          checked={enabled}
          onCheckedChange={(checked) =>
            updateSettings({
              primarySelectionMiddleClickPaste: checked
            })
          }
        />
      </SearchableSetting>
      {getRendererAppPlatform() === 'darwin' && !isWebClientLocation() ? (
        <SearchableSetting id={swipeEntry.targetSectionId} {...swipeEntry}>
          <SettingsSwitchRow
            label={swipeEntry.title}
            description={swipeEntry.description}
            checked={swipeEnabled}
            onChange={() => updateSettings({ swipeHistoryNavigation: !swipeEnabled })}
          />
        </SearchableSetting>
      ) : null}
    </SettingsGroup>
  )
}
