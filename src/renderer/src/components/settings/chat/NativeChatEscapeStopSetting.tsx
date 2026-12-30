import { useId } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  nativeChatEscapeStopBehavior,
  type NativeChatEscapeStopBehavior
} from '../../../../../shared/native-chat/input/composer/native-chat-escape-stop'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsSearchEntry } from '../search/settings-search'

/** Whether Escape needs one press, two, or never stops a running turn. */
export function NativeChatEscapeStopSetting({
  settings,
  updateSettings,
  entry,
  forceVisible
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  entry: SettingsSearchEntry & { targetSectionId: string; title: string; description: string }
  forceVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  const options: readonly { value: NativeChatEscapeStopBehavior; label: string }[] = [
    {
      value: 'confirm',
      label: t('components.settings.nativeChat.escapeToStopOptionConfirm', 'Press twice')
    },
    {
      value: 'stop',
      label: t('components.settings.nativeChat.escapeToStopOptionStop', 'Press once')
    },
    {
      value: 'ignore',
      label: t('components.settings.nativeChat.escapeToStopOptionIgnore', 'Do nothing')
    }
  ]
  return (
    <SearchableSetting
      {...entry}
      id={entry.targetSectionId}
      forceVisible={forceVisible}
      className="max-w-none"
    >
      <SettingsRow
        label={entry.title}
        labelId={labelId}
        description={entry.description}
        control={
          <SettingsSegmentedControl
            size="sm"
            ariaLabelledBy={labelId}
            value={nativeChatEscapeStopBehavior(settings)}
            onChange={(value) => updateSettings({ nativeChatEscapeToStop: value })}
            options={options}
          />
        }
      />
    </SearchableSetting>
  )
}
