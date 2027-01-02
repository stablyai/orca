import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import {
  getHostSettingUnsupportedNote,
  useHostSetting,
  useSettingsHostLabel
} from '../../host-scope/use-host-setting'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { ZCODE_SEARCH_KEYWORDS } from '../accounts-zcode-plan-search'
import type { UsageCredentialHost } from './usage-credential-host'

type ZcodePlanKeyUsageOnlyModel = {
  usageOnly: boolean
  disabled: boolean
  unsupportedNote: string | null
  toggle: (next: boolean) => void
}

export function useZcodePlanKeyUsageOnly({
  host,
  hostNamed,
  hostAvailable,
  webClient,
  localSettings,
  updateLocalSettings
}: {
  host: UsageCredentialHost
  hostNamed: boolean
  hostAvailable: boolean
  webClient: boolean
  localSettings: GlobalSettings
  updateLocalSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
}): ZcodePlanKeyUsageOnlyModel {
  const t = useTranslate()
  const hostLabel = host.label
  const settingsHostLabel = useSettingsHostLabel(host.owner)
  const { setting, readOnly, update } = useHostSetting({
    owner: host.owner,
    available: hostAvailable,
    settingKey: 'zcodePlanKeyUsageOnly',
    localSettings,
    updateLocalSettings,
    updateFailedMessage:
      hostLabel === null || hostNamed
        ? t(
            'auto.components.settings.useUsageHostSettings.updateFailed',
            'Could not update the setting on {{host}}.',
            { host: settingsHostLabel }
          )
        : t(
            'auto.components.settings.useUsageHostSettings.updateFailedNoName',
            'Could not update the setting on the remote server.'
          )
  })
  const usageOnly = webClient
    ? localSettings.zcodePlanKeyUsageOnly === true
    : setting.state === 'ready' && setting.value
  const unsupported = !webClient && (setting.state === 'unsupported' || readOnly)
  const unsupportedNote = unsupported
    ? hostLabel !== null && !hostNamed
      ? t(
          'auto.components.settings.ZcodePlanAccountsSection.usageOnlyUnsupportedNoName',
          'Update Orca on the remote server to change this setting there.'
        )
      : getHostSettingUnsupportedNote(settingsHostLabel, t)
    : null
  return {
    usageOnly,
    disabled: webClient || setting.state !== 'ready' || readOnly,
    unsupportedNote,
    toggle: (next) => {
      void update(next)
    }
  }
}

export function ZcodePlanKeyUsageOnlySetting({
  model
}: {
  model: ZcodePlanKeyUsageOnlyModel
}): React.JSX.Element {
  const t = useTranslate()
  const title = t(
    'auto.components.settings.ZcodePlanAccountsSection.usageOnlyTitle',
    'Use saved key for usage tracking only'
  )
  const description = t(
    'auto.components.settings.ZcodePlanAccountsSection.usageOnlyDescription',
    'Use the saved API key only for status-bar quota instead of ZCode chat auth. Standalone ZCode CLI keeps its own sign-in and accounts (including Start Plan); ZCode Desktop’s bundled runtime still uses its own stored Coding Plan credential if present. Turn off to also use the saved key for ZCode Coding Plan chats.'
  )

  return (
    <SearchableSetting
      id="settings-accounts-zcode-usage-only"
      title={title}
      description={description}
      keywords={ZCODE_SEARCH_KEYWORDS}
    >
      <SettingsSwitchRow
        label={title}
        description={model.unsupportedNote ?? description}
        checked={model.usageOnly}
        disabled={model.disabled}
        onChange={model.toggle}
      />
    </SearchableSetting>
  )
}
