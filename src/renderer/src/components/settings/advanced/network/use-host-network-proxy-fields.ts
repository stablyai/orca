import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../../host-scope/use-host-setting'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import type { Translate } from '@/i18n/use-translate'

export function useHostNetworkProxyFields(args: {
  hostScope: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  t: Translate
}) {
  const { hostScope, settings, updateSettings, t } = args
  const isLocalHost = hostScope.target.kind === 'local'
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const hostArgs = {
    owner: hostScope.target,
    available: hostScope.available,
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  }
  const proxyUrlSetting = useHostSetting({ ...hostArgs, settingKey: 'httpProxyUrl' })
  const bypassRulesSetting = useHostSetting({ ...hostArgs, settingKey: 'httpProxyBypassRules' })
  const effectiveHttpProxyUrl =
    proxyUrlSetting.setting.state === 'ready' ? proxyUrlSetting.setting.value : ''
  const effectiveBypassRules =
    bypassRulesSetting.setting.state === 'ready' ? bypassRulesSetting.setting.value : ''
  const proxyLoadFailed =
    !isLocalHost &&
    (!hostScope.available ||
      proxyUrlSetting.setting.state === 'error' ||
      bypassRulesSetting.setting.state === 'error')
  const proxyUnsupported =
    proxyUrlSetting.setting.state === 'unsupported' ||
    bypassRulesSetting.setting.state === 'unsupported' ||
    proxyUrlSetting.readOnly ||
    bypassRulesSetting.readOnly
  const proxyFieldsEditable =
    hostScope.available &&
    proxyUrlSetting.setting.state === 'ready' &&
    bypassRulesSetting.setting.state === 'ready' &&
    !proxyUrlSetting.readOnly &&
    !bypassRulesSetting.readOnly

  const httpProxySummary = proxyLoadFailed
    ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
    : proxyUnsupported
      ? getHostSettingUnsupportedNote(hostLabel, t)
      : t(
          'auto.components.settings.AdvancedNetworkSettingsSection.1e214e265a',
          'Leave blank to use system settings and inherited proxy variables.'
        )

  return {
    isLocalHost,
    effectiveHttpProxyUrl,
    effectiveBypassRules,
    proxyFieldsEditable,
    httpProxySummary,
    updateProxyUrl: proxyUrlSetting.update,
    updateBypassRules: bypassRulesSetting.update
  }
}
