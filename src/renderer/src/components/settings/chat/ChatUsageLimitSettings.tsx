import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getChatBehaviorEntriesByKey } from './chat-behavior-search'
import { NativeChatHostSwitchSetting } from './NativeChatHostSwitchSetting'
import { NativeChatUsageLimitWarningSetting } from './NativeChatUsageLimitWarningSetting'

type ChatUsageLimitSettingsProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  hostScope: SettingsHostScope
  /** Whether the picked host continues chats after a limit resets; the row is hidden otherwise. */
  hostContinuesUsageLimits: boolean
  forceVisible: boolean
}

/** What a chat does when a usage limit resets, and before it is reached. */
export function ChatUsageLimitSettings({
  settings,
  updateSettings,
  hostScope,
  hostContinuesUsageLimits,
  forceVisible
}: ChatUsageLimitSettingsProps): React.JSX.Element {
  const t = useTranslate()
  const entries = getChatBehaviorEntriesByKey()
  // Only force-on locally; older remote hosts may still treat switching and auto-continue separately.
  const automaticSwitchingOn =
    hostScope.target.kind === 'local' && settings.automaticAccountSwitching === true
  return (
    <>
      {hostContinuesUsageLimits ? (
        <SearchableSetting
          {...entries.autoContinueAfterUsageLimit}
          id={entries.autoContinueAfterUsageLimit.targetSectionId}
          forceVisible={forceVisible}
          className="max-w-none"
        >
          {automaticSwitchingOn ? (
            <SettingsSwitchRow
              label={entries.autoContinueAfterUsageLimit.title}
              description={t(
                'components.settings.nativeChat.usageLimitContinueForcedBySwitching',
                'Always on while Switch accounts automatically is on.'
              )}
              checked
              disabled
              ariaLabel={entries.autoContinueAfterUsageLimit.title}
              onChange={() => {}}
            />
          ) : (
            <NativeChatHostSwitchSetting
              settings={settings}
              hostScope={hostScope}
              settingKey="nativeChatAutoContinueAfterUsageLimit"
              label={entries.autoContinueAfterUsageLimit.title}
              description={entries.autoContinueAfterUsageLimit.description}
              ariaLabel={t(
                'components.settings.nativeChat.usageLimitContinueToggleLabel',
                'Toggle continuing chats when a usage limit resets'
              )}
            />
          )}
        </SearchableSetting>
      ) : null}
      <SearchableSetting
        {...entries.usageLimitWarning}
        id={entries.usageLimitWarning.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <NativeChatUsageLimitWarningSetting
          settings={settings}
          updateSettings={updateSettings}
          hostScope={hostScope}
          title={entries.usageLimitWarning.title}
          description={entries.usageLimitWarning.description}
        />
      </SearchableSetting>
    </>
  )
}
