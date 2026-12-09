import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { Switch } from '../../../ui/switch'
import { NumberField, SettingsRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { useTranslate } from '@/i18n/use-translate'
import { getTerminalAutoFitSearchEntry } from './terminal-typography-search'
import { resolveTerminalAutoFitConfig } from '@/lib/pane-manager/terminal-fit/terminal-auto-fit-font'

export function TerminalAutoFitFontSetting({
  settings,
  updateSettings,
  forceVisible = false
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisible?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const autoFit = resolveTerminalAutoFitConfig(settings)
  const enabled = autoFit.enabled
  const entry = getTerminalAutoFitSearchEntry()
  const label = entry.title
  const description = entry.description
  return (
    <SearchableSetting
      title={label}
      description={description}
      keywords={entry.keywords}
      forceVisible={forceVisible}
    >
      <SettingsRow
        label={label}
        description={description}
        control={
          <Switch
            aria-label={label}
            checked={enabled}
            onCheckedChange={(checked) => updateSettings({ terminalAutoFitFont: checked })}
          />
        }
      />
      {enabled ? (
        <div className="ml-4 space-y-3 border-l border-border pl-4">
          <NumberField
            className="py-0"
            label={t('settings.terminal.autoFit.minColumns', 'Minimum columns')}
            value={autoFit.minColumns}
            min={20}
            max={300}
            integer
            onChange={(value) => updateSettings({ terminalAutoFitMinColumns: value })}
          />
          <NumberField
            className="py-0"
            label={t('settings.terminal.autoFit.minFontSize', 'Smallest font size')}
            value={autoFit.minFontSize}
            min={6}
            max={24}
            integer
            suffix="px"
            onChange={(value) => updateSettings({ terminalAutoFitMinFontSize: value })}
          />
        </div>
      ) : null}
    </SearchableSetting>
  )
}
