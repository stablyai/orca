import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { getBrowserPaneSettingKeywords } from './browser-pane-search'

export function BrowserFullUrlSetting(): React.JSX.Element {
  const t = useTranslate()
  const checked = useAppStoreKey('browserAlwaysShowFullUrl')
  const title = t('settings.browser.fullUrl.title', 'Always show full URL')
  const description = t(
    'settings.browser.fullUrl.description',
    'Keep the address bar URL scheme visible even when the field is not focused.'
  )

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getBrowserPaneSettingKeywords('fullUrl')}
    >
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={checked}
        onChange={appStoreActions.setBrowserAlwaysShowFullUrl}
      />
    </SearchableSetting>
  )
}
