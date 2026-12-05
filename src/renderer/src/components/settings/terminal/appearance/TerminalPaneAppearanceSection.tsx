import { DEFAULT_TERMINAL_INACTIVE_PANE_OPACITY } from '../../../../../../shared/terminal/appearance/terminal-pane-opacity'
import { NumberField } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroupSubsection } from '../../section-layout/SettingsGroup'
import { clampNumber, resolvePaneStyleOptions } from '@/lib/terminal/appearance/terminal-theme'
import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'

type TerminalPaneAppearanceSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function TerminalPaneAppearanceSection({
  settings,
  updateSettings
}: TerminalPaneAppearanceSectionProps): React.JSX.Element {
  const t = useTranslate()
  const paneStyleOptions = resolvePaneStyleOptions(settings)

  return (
    <SettingsGroupSubsection
      title={t('auto.components.settings.TerminalAppearanceSection.0f6515bf50', 'Terminal panes')}
    >
      <SearchableSetting
        title={t(
          'auto.components.settings.TerminalAppearanceSection.4d8b35c479',
          'Inactive pane opacity'
        )}
        description={t(
          'auto.components.settings.TerminalAppearanceSection.db632cb50e',
          'Opacity applied to panes that are not currently active.'
        )}
        keywords={['pane', 'opacity', 'dimming']}
      >
        <NumberField
          label={t(
            'auto.components.settings.TerminalAppearanceSection.4d8b35c479',
            'Inactive pane opacity'
          )}
          description={t(
            'auto.components.settings.TerminalAppearanceSection.dimUnfocusedPanes',
            'Dim unfocused panes.'
          )}
          value={paneStyleOptions.inactivePaneOpacity}
          defaultValue={DEFAULT_TERMINAL_INACTIVE_PANE_OPACITY}
          min={0}
          max={1}
          step={0.05}
          suffix="0-1"
          onChange={(value) =>
            updateSettings({
              terminalInactivePaneOpacity: clampNumber(value, 0, 1)
            })
          }
        />
      </SearchableSetting>
    </SettingsGroupSubsection>
  )
}
