import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsSearchEntry } from '../search/settings-search'
import { NativeChatHostSwitchSetting } from './NativeChatHostSwitchSetting'

export function NativeChatRewindCheckpointsSetting({
  settings,
  hostScope,
  entry,
  forceVisible
}: {
  settings: GlobalSettings
  hostScope: SettingsHostScope
  entry: SettingsSearchEntry & { targetSectionId: string; title: string; description: string }
  forceVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SearchableSetting
      {...entry}
      id={entry.targetSectionId}
      forceVisible={forceVisible}
      className="max-w-none"
    >
      <NativeChatHostSwitchSetting
        settings={settings}
        hostScope={hostScope}
        settingKey="nativeChatRewindCheckpoints"
        label={entry.title}
        description={entry.description}
        ariaLabel={t(
          'components.settings.nativeChat.rewindCheckpointsToggleLabel',
          'Toggle pre-turn Git rewind checkpoints'
        )}
      />
    </SearchableSetting>
  )
}
