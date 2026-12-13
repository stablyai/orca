import {
  NumberField,
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
import { SettingsGroupSubsection } from '../../section-layout/SettingsGroup'
import { clampNumber } from '@/lib/terminal/appearance/terminal-theme'
import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'

type TerminalCursorAppearanceSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function TerminalCursorAppearanceSection({
  settings,
  updateSettings
}: TerminalCursorAppearanceSectionProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <SettingsGroupSubsection
      title={t('auto.components.settings.TerminalAppearanceSection.abcb4dd019', 'Terminal Cursor')}
    >
      <SearchableSetting
        title={t('auto.components.settings.TerminalAppearanceSection.4adb9364f4', 'Cursor shape')}
        description={t(
          'auto.components.settings.TerminalAppearanceSection.d455f2ef4f',
          'Default cursor appearance for Orca terminal panes.'
        )}
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.f66a7cf715', fallback: 'terminal' },
            { key: 'auto.components.settings.terminal.search.6eaf7ee0e4', fallback: 'cursor' },
            { key: 'auto.components.settings.terminal.search.a6e9dcc829', fallback: 'bar' },
            { key: 'auto.components.settings.terminal.search.015c82349f', fallback: 'block' },
            { key: 'auto.components.settings.terminal.search.eefd1d8332', fallback: 'underline' }
          ],
          t
        )}
      >
        <SettingsRow
          label={t('auto.components.settings.TerminalAppearanceSection.4adb9364f4', 'Cursor shape')}
          control={
            <SettingsSegmentedControl
              ariaLabel={t(
                'auto.components.settings.TerminalAppearanceSection.4adb9364f4',
                'Cursor shape'
              )}
              value={settings.terminalCursorStyle}
              onChange={(option) => updateSettings({ terminalCursorStyle: option })}
              options={[
                {
                  value: 'bar',
                  label: t('auto.components.settings.TerminalAppearanceSection.e070e8aeba', 'Bar')
                },
                {
                  value: 'block',
                  label: t('auto.components.settings.TerminalAppearanceSection.52854a5608', 'Block')
                },
                {
                  value: 'underline',
                  label: t(
                    'auto.components.settings.TerminalAppearanceSection.2e5aec3cf6',
                    'Underline'
                  )
                }
              ]}
            />
          }
        />
      </SearchableSetting>

      <SearchableSetting
        title={t(
          'auto.components.settings.TerminalAppearanceSection.74736cc9b1',
          'Blinking Cursor'
        )}
        description={t(
          'auto.components.settings.TerminalAppearanceSection.2de6b5a699',
          'Uses the blinking variant of the selected cursor shape.'
        )}
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.f66a7cf715', fallback: 'terminal' },
            { key: 'auto.components.settings.terminal.search.6eaf7ee0e4', fallback: 'cursor' },
            { key: 'auto.components.settings.terminal.search.25f606d9e5', fallback: 'blink' }
          ],
          t
        )}
      >
        <SettingsSwitchRow
          label={t(
            'auto.components.settings.TerminalAppearanceSection.74736cc9b1',
            'Blinking Cursor'
          )}
          checked={settings.terminalCursorBlink}
          onChange={() => updateSettings({ terminalCursorBlink: !settings.terminalCursorBlink })}
        />
      </SearchableSetting>

      <SearchableSetting
        title={t('auto.components.settings.TerminalAppearanceSection.55c3f22e7c', 'Cursor opacity')}
        description={t(
          'auto.components.settings.TerminalAppearanceSection.04cdf85dec',
          'Opacity of the terminal cursor.'
        )}
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.f66a7cf715', fallback: 'terminal' },
            { key: 'auto.components.settings.terminal.search.6eaf7ee0e4', fallback: 'cursor' },
            { key: 'auto.components.settings.terminal.search.46d99ef4bb', fallback: 'opacity' },
            {
              key: 'auto.components.settings.terminal.search.4f7f8f28ca',
              fallback: 'transparency'
            }
          ],
          t
        )}
      >
        <NumberField
          label={t(
            'auto.components.settings.TerminalAppearanceSection.55c3f22e7c',
            'Cursor opacity'
          )}
          description=""
          value={settings.terminalCursorOpacity ?? 1}
          defaultValue={1}
          min={0}
          max={1}
          step={0.05}
          suffix="0-1"
          onChange={(value) =>
            updateSettings({
              terminalCursorOpacity: clampNumber(value, 0, 1)
            })
          }
        />
      </SearchableSetting>
    </SettingsGroupSubsection>
  )
}
