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
import {
  getTerminalBoldBrightSearchEntry,
  getTerminalRtlAlignmentSearchEntry
} from './terminal-typography-search'
import { getTerminalImageSearchEntries } from './terminal-image-search'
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
  const [rtlAlignment] = getTerminalRtlAlignmentSearchEntry(t)
  const [inlineImages, imagePreviews] = getTerminalImageSearchEntries()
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
          'Auto tries WebGL and falls back to the DOM on Linux if the GPU is unknown or software-rendered.'
        )}
        keywords={searchKeywords(
          [
            ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
            ['auto.components.settings.terminal.search.db82cb13b0', 'gpu'],
            ['auto.components.settings.terminal.search.4b4e80d850', 'acceleration'],
            ['auto.components.settings.terminal.search.6cddc858ba', 'webgl'],
            ['auto.components.settings.terminal.search.fffa9ab980', 'renderer'],
            ['auto.components.settings.terminal.search.bc7ae1f7c0', 'rendering'],
            ['auto.components.settings.terminal.search.7d924d870d', 'graphics'],
            ['auto.components.settings.terminal.search.1abcf4d7de', 'linux']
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
      <SearchableSetting {...rtlAlignment} className="py-2">
        <SettingsSwitchRow
          label={rtlAlignment.title}
          description={rtlAlignment.description}
          checked={settings.terminalRightAlignRtl === true}
          onChange={() =>
            updateSettings({ terminalRightAlignRtl: settings.terminalRightAlignRtl !== true })
          }
        />
      </SearchableSetting>
      <SearchableSetting {...inlineImages} className="py-2">
        <SettingsSwitchRow
          label={inlineImages.title}
          description={inlineImages.description}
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
      <SearchableSetting {...imagePreviews} className="py-2">
        <SettingsSwitchRow
          label={imagePreviews.title}
          description={imagePreviews.description}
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
