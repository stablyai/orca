import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { useServerSettingValue, type HostSettingsReply } from '../host-scope/use-host-setting'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting
} from '../../../../../shared/settings/host-owned-settings'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

const readGemini = (settings: HostSettingsReply) =>
  hostAcceptsSettingWrite(settings, 'accountCapacityGemini')
    ? readHostOwnedSetting(settings, 'accountCapacityGemini')
    : undefined

export function GeminiCapacityRoutingOption({
  model,
  environmentId
}: {
  model: AccountsPaneSectionModel
  environmentId: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const remote = useServerSettingValue({
    environmentId,
    read: readGemini,
    updateFailedMessage: t('accounts.capacity.saveFailed', 'Could not save reserve')
  })
  if (environmentId && remote.setting.state !== 'ready') {
    return null
  }
  const enabled =
    environmentId && remote.setting.state === 'ready'
      ? remote.setting.value
      : model.settings.accountCapacityGemini === true
  return (
    <GeminiCapacityRoutingControl
      enabled={enabled}
      onChange={async (checked) => {
        const patch = {
          accountCapacityGemini: checked,
          ...(checked ? { accountCapacityRouting: true, geminiCliOAuthEnabled: true } : {})
        }
        await (environmentId ? remote.update(patch, checked) : model.updateSettingsOrThrow(patch))
      }}
    />
  )
}

export function GeminiCapacityRoutingControl({
  enabled,
  onChange
}: {
  enabled: boolean | undefined
  onChange: (checked: boolean) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2">
      <Label variant="control">
        <Switch checked={enabled} onCheckedChange={onChange} />
        {t('accounts.capacity.geminiFallback', 'Include Gemini in automatic routing')}
      </Label>
      <p className="text-xs text-muted-foreground">
        {t(
          'accounts.capacity.geminiScope',
          'Use 100% of the Google login’s available quota; keep no reserve. Enables quota monitoring. New chats without an explicit model may use Gemini when Claude or Codex has no usable capacity. Existing conversations keep their provider.'
        )}
      </p>
    </div>
  )
}
