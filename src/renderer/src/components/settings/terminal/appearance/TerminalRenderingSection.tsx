import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
import { TerminalContrastSetting } from './TerminalContrastSetting'
import { useTranslate } from '@/i18n/use-translate'
import { resolveTerminalInlineImagesEnabled } from '../../../../../../shared/terminal/images/terminal-inline-images-settings'
import { resolveTerminalBoldBrightColors } from '@/lib/pane-manager/pane-terminal-options'
import { getTerminalBoldBrightSearchEntry } from './terminal-typography-search'
import { SettingsGroup } from '../../section-layout/SettingsGroup'

type TerminalRenderingSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function TerminalRenderingSection({
  settings,
  updateSettings
}: TerminalRenderingSectionProps): React.JSX.Element {
  const t = useTranslate()
  const [boldBright] = getTerminalBoldBrightSearchEntry()
  return (
    <SettingsGroup
      key="rendering"
      title={t('auto.components.settings.TerminalPane.2fba319f21', 'Rendering')}
      description={t(
        'auto.components.settings.TerminalPane.72bc9334a0',
        'Terminal renderer behavior for live panes and new panes.'
      )}
    >
      <SearchableSetting
        title={t('auto.components.settings.TerminalPane.37389522c6', 'GPU acceleration')}
        description={t(
          'auto.components.settings.TerminalPane.f07dfb4466',
          'Controls whether the terminal uses xterm.js WebGL rendering. Auto tries WebGL when the renderer is supported, with a conservative Linux fallback for software or unknown GPU renderers.'
        )}
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.f66a7cf715', fallback: 'terminal' },
            { key: 'auto.components.settings.terminal.search.db82cb13b0', fallback: 'gpu' },
            {
              key: 'auto.components.settings.terminal.search.4b4e80d850',
              fallback: 'acceleration'
            },
            { key: 'auto.components.settings.terminal.search.6cddc858ba', fallback: 'webgl' },
            { key: 'auto.components.settings.terminal.search.fffa9ab980', fallback: 'renderer' },
            { key: 'auto.components.settings.terminal.search.bc7ae1f7c0', fallback: 'rendering' },
            { key: 'auto.components.settings.terminal.search.7d924d870d', fallback: 'graphics' },
            { key: 'auto.components.settings.terminal.search.1abcf4d7de', fallback: 'linux' }
          ],
          t
        )}
      >
        <SettingsRow
          className="[&>div:first-child]:basis-48"
          label={t('auto.components.settings.TerminalPane.37389522c6', 'GPU acceleration')}
          description={
            settings.terminalGpuAcceleration === 'off'
              ? t(
                  'auto.components.settings.TerminalPane.fe4acf36c6',
                  'WebGL disabled; DOM renderer for max compatibility.'
                )
              : settings.terminalGpuAcceleration === 'on'
                ? t(
                    'auto.components.settings.TerminalPane.7eaccc1424',
                    'WebGL is always attempted for terminal panes.'
                  )
                : t(
                    'auto.components.settings.TerminalPane.e0996d141a',
                    'Auto tries WebGL, with DOM fallback for unsupported or risky renderers.'
                  )
          }
          control={
            <SettingsSegmentedControl
              wrap
              ariaLabel={t('auto.components.settings.TerminalPane.37389522c6', 'GPU acceleration')}
              value={settings.terminalGpuAcceleration ?? 'auto'}
              onChange={(option) => updateSettings({ terminalGpuAcceleration: option })}
              options={[
                {
                  value: 'auto',
                  label: t('auto.components.settings.TerminalPane.43c2ff7b0e', 'Auto')
                },
                {
                  value: 'on',
                  label: t('auto.components.settings.TerminalPane.9c0b1c1792', 'On')
                },
                {
                  value: 'off',
                  label: t('auto.components.settings.TerminalPane.3fe1c5bfe0', 'Off')
                }
              ]}
            />
          }
        />
      </SearchableSetting>

      <TerminalContrastSetting settings={settings} updateSettings={updateSettings} />

      <SearchableSetting {...boldBright} className="py-2">
        <SettingsSwitchRow
          label={boldBright.title}
          description={boldBright.description}
          checked={resolveTerminalBoldBrightColors(settings.terminalBoldBrightColors)}
          onChange={() =>
            updateSettings({
              terminalBoldBrightColors: !resolveTerminalBoldBrightColors(
                settings.terminalBoldBrightColors
              )
            })
          }
        />
      </SearchableSetting>
      <SearchableSetting
        title={t('auto.components.settings.TerminalRenderingSection.08db7947d8', 'Inline images')}
        description={t(
          'auto.components.settings.TerminalRenderingSection.fffab5890b',
          'Display images directly in the terminal using SIXEL, iTerm2 (IIP), and Kitty graphics protocols.'
        )}
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.f66a7cf715', fallback: 'terminal' },
            { key: 'components.settings.terminal.search.image', fallback: 'image' },
            { key: 'components.settings.terminal.search.images', fallback: 'images' },
            {
              key: 'components.settings.terminal.search.inline',
              fallback: 'inline',
              aliases: ['sixel', 'iterm', 'iip', 'kitty']
            },
            { key: 'auto.components.settings.terminal.search.7d924d870d', fallback: 'graphics' },
            { key: 'components.settings.terminal.search.picture', fallback: 'picture' }
          ],
          t
        )}
        className="py-2"
      >
        <SettingsSwitchRow
          label={t('auto.components.settings.TerminalRenderingSection.08db7947d8', 'Inline images')}
          description={t(
            'auto.components.settings.TerminalRenderingSection.fffab5890b',
            'Display images directly in the terminal using SIXEL, iTerm2 (IIP), and Kitty graphics protocols.'
          )}
          checked={resolveTerminalInlineImagesEnabled(settings.terminalInlineImages)}
          onChange={() =>
            updateSettings({
              terminalInlineImages: !resolveTerminalInlineImagesEnabled(
                settings.terminalInlineImages
              )
            })
          }
        />
      </SearchableSetting>
      <SearchableSetting
        title={t('terminal.recentImages.setting', 'Pasted and dropped image previews')}
        description={t(
          'terminal.recentImages.settingDescription',
          'Show recent local images in the pane header after you paste or drop them.'
        )}
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.f66a7cf715', fallback: 'terminal' },
            {
              key: 'auto.components.settings.terminal.clipboard.search.5fb3512e8c',
              fallback: 'paste'
            },
            { key: 'components.settings.terminal.search.drop', fallback: 'drop' },
            { key: 'components.settings.terminal.search.image', fallback: 'image' },
            { key: 'auto.components.settings.terminal.search.7718d70356', fallback: 'preview' }
          ],
          t
        )}
        className="py-2"
      >
        <SettingsSwitchRow
          label={t('terminal.recentImages.setting', 'Pasted and dropped image previews')}
          description={t(
            'terminal.recentImages.settingDescription',
            'Show recent local images in the pane header after you paste or drop them.'
          )}
          checked={settings.terminalDroppedImagesPreview !== false}
          onChange={() =>
            updateSettings({
              terminalDroppedImagesPreview: settings.terminalDroppedImagesPreview === false
            })
          }
        />
      </SearchableSetting>
    </SettingsGroup>
  )
}
