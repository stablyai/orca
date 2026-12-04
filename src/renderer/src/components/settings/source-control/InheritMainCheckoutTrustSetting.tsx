import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import {
  INHERIT_MAIN_CHECKOUT_TRUST_SECTION_ID,
  getInheritMainCheckoutTrustDescription,
  getInheritMainCheckoutTrustKeywords,
  getInheritMainCheckoutTrustTitle
} from './inherit-main-checkout-trust-copy'

/** The agents' trust stores live on the host that creates the worktree, so the switch reads and writes that host. */
export function InheritMainCheckoutTrustSetting({
  hostScope,
  settings,
  updateSettings
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const title = getInheritMainCheckoutTrustTitle(t)
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, update, readOnly } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'inheritMainCheckoutTrustOnWorktreeCreate',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  return (
    <SearchableSetting
      id={INHERIT_MAIN_CHECKOUT_TRUST_SECTION_ID}
      title={title}
      description={getInheritMainCheckoutTrustDescription(t)}
      keywords={getInheritMainCheckoutTrustKeywords()}
      className="flex items-center justify-between gap-4 py-3"
    >
      <div className="space-y-0.5">
        <Label>{title}</Label>
        <p className="text-xs text-muted-foreground">
          {setting.state === 'error' || !hostScope.available
            ? t(
                'components.settings.hostScope.loadFailed',
                'Could not load settings for this host.'
              )
            : setting.state === 'unsupported' || readOnly
              ? getHostSettingUnsupportedNote(hostLabel, t)
              : getInheritMainCheckoutTrustDescription(t)}
        </p>
      </div>
      <Switch
        aria-label={title}
        checked={setting.state === 'ready' && setting.value}
        disabled={setting.state !== 'ready' || readOnly || !hostScope.available}
        onCheckedChange={(checked) => void update(checked)}
      />
    </SearchableSetting>
  )
}
