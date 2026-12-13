import { DEFAULT_TERMINAL_INACTIVE_PANE_OPACITY } from '../../../../../../shared/terminal/appearance/terminal-pane-opacity'
import { NumberField } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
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
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.846a7a1204', fallback: 'pane' },
            { key: 'auto.components.settings.terminal.search.46d99ef4bb', fallback: 'opacity' },
            { key: 'auto.components.settings.terminal.search.6c4c85ba43', fallback: 'dimming' }
          ],
          t
        )}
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
      <SearchableSetting
        title={t(
          'auto.components.settings.TerminalAppearanceSection.835aad4f9d',
          'Divider thickness'
        )}
        description={t(
          'auto.components.settings.TerminalAppearanceSection.a14a427ae4',
          'Thickness of the pane divider line.'
        )}
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.846a7a1204', fallback: 'pane' },
            { key: 'auto.components.settings.terminal.search.781f49d942', fallback: 'divider' },
            { key: 'auto.components.settings.terminal.search.f637a7dee9', fallback: 'thickness' }
          ],
          t
        )}
      >
        <NumberField
          label={t(
            'auto.components.settings.TerminalAppearanceSection.835aad4f9d',
            'Divider thickness'
          )}
          description=""
          value={paneStyleOptions.dividerThicknessPx}
          defaultValue={3}
          min={1}
          max={32}
          step={1}
          suffix="px"
          onChange={(value) =>
            updateSettings({
              terminalDividerThicknessPx: clampNumber(value, 1, 32)
            })
          }
        />
      </SearchableSetting>
    </SettingsGroupSubsection>
  )
}
