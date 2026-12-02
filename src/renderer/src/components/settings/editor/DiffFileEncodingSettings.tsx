import { useTranslate } from '@/i18n/use-translate'
import { GIT_DIFF_ENCODINGS } from '../../../../../shared/git/diff/git-diff-encoding'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsSearchableSelect } from '../form-controls/SettingsSearchableSelect'
import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { SearchableSetting } from '../section-layout/SearchableSetting'

const diffEncodingGroups = [
  {
    key: 'file-encodings',
    options: GIT_DIFF_ENCODINGS.map((encoding) => ({
      value: encoding,
      label: encoding
        .replace(/^utf(8|16)/, 'UTF-$1')
        .replace(/^iso8859(\d+)$/, 'ISO-8859-$1')
        .replace(/^windows(\d+)$/, 'Windows-$1')
        .replace(/^cp950$/, 'Big5 (CP950)')
        .replace(/^shiftjis$/, 'Shift JIS')
        .replace(/^(gb.*|euc.*|cp.*|koi8.*)$/i, (name) => name.toUpperCase()),
      keywords: [encoding]
    }))
  }
]

export function DiffFileEncodingSettings({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const fileEncodingLabel = t('settings.general.diffFileEncoding', 'File encoding')

  return (
    <>
      <SettingsRow
        id={GENERAL_SETTING_ANCHORS.diffFileEncoding}
        label={fileEncodingLabel}
        description={t(
          'settings.general.diffFileEncodingDescription',
          'Choose how Git diffs display files saved in a legacy encoding such as GBK.'
        )}
        control={
          <SettingsSearchableSelect
            ariaLabel={fileEncodingLabel}
            value={settings.diffFileEncoding ?? 'utf8'}
            groups={diffEncodingGroups}
            searchPlaceholder={t('settings.general.searchFileEncodings', 'Search encodings')}
            onValueChange={(value) => {
              const encoding = GIT_DIFF_ENCODINGS.find((option) => option === value)
              if (encoding) {
                updateSettings({ diffFileEncoding: encoding })
              }
            }}
          />
        }
      />
      <SearchableSetting
        id={GENERAL_SETTING_ANCHORS.diffGuessFileEncoding}
        title={t('settings.general.diffGuessFileEncoding', 'Guess file encoding')}
        description={t(
          'settings.general.diffGuessFileEncodingDescription',
          'Try to detect the encoding of non-UTF-8 files when opening Git diffs.'
        )}
        keywords={['diff', 'encoding', 'charset', 'gbk', 'gb18030']}
      >
        <SettingsSwitchRow
          label={t('settings.general.diffGuessFileEncoding', 'Guess file encoding')}
          description={t(
            'settings.general.diffGuessFileEncodingDescription',
            'Try to detect the encoding of non-UTF-8 files when opening Git diffs.'
          )}
          checked={settings.diffGuessFileEncoding === true}
          onChange={() =>
            updateSettings({ diffGuessFileEncoding: !settings.diffGuessFileEncoding })
          }
        />
      </SearchableSetting>
    </>
  )
}
