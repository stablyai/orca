import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useTranslate } from '../../../../i18n/use-translate'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import {
  getThreadAutoDoneOnTabCloseDescription,
  getThreadAutoDoneOnTabCloseSearchKeywords,
  getThreadAutoDoneOnTabCloseTitle
} from './thread-auto-done-on-tab-close-copy'

type ThreadAutoDoneOnTabCloseSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function ThreadAutoDoneOnTabCloseSetting({
  settings,
  updateSettings
}: ThreadAutoDoneOnTabCloseSettingProps): React.JSX.Element {
  const t = useTranslate()
  const title = getThreadAutoDoneOnTabCloseTitle(t)
  const description = getThreadAutoDoneOnTabCloseDescription(t)
  const enabled = settings.threadAutoDoneOnTabClose === true
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getThreadAutoDoneOnTabCloseSearchKeywords(t)}
    >
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={enabled}
        onChange={() => updateSettings({ threadAutoDoneOnTabClose: !enabled })}
        ariaLabel={title}
      />
    </SearchableSetting>
  )
}
