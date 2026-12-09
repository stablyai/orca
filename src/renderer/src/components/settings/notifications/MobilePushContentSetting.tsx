import { useTranslate } from '@/i18n/use-translate'
import { isMobilePushDeliveryMode } from '../../../../../shared/notifications/notification-settings-types'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { useServerSettingValue, type HostSettingsReply } from '../host-scope/use-host-setting'

function readPolicy(settings: HostSettingsReply) {
  const policy = settings.mobilePushPolicy
  return policy && isMobilePushDeliveryMode(policy.mode) && typeof policy.overridden === 'boolean'
    ? policy
    : undefined
}

export function MobilePushContentSetting({
  environmentId
}: {
  environmentId: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const { setting, update, retry } = useServerSettingValue({
    environmentId,
    includeLocal: true,
    read: readPolicy,
    updateFailedMessage: t(
      'settings.mobilePush.updateFailed',
      "Couldn't update mobile push content."
    )
  })
  const policy = setting.state === 'ready' ? setting.value : undefined
  return (
    <div data-settings-row="" className="space-y-2 py-2">
      <Label htmlFor="mobile-push-content">
        {t('settings.mobilePush.title', 'Mobile push content')}
      </Label>
      <p className="text-xs text-muted-foreground">
        {policy?.overridden
          ? t('settings.mobilePush.override', 'Set by ORCA_MOBILE_PUSH_MODE on this host.')
          : setting.state === 'unsupported'
            ? t(
                'settings.mobilePush.unsupported',
                'Update this host to change mobile push content.'
              )
            : setting.state === 'error'
              ? t('settings.mobilePush.loadFailed', "Couldn't load mobile push content.")
              : t(
                  'settings.mobilePush.description',
                  'Redacted sends a generic alert without project names, paths, or agent output.'
                )}
      </p>
      {setting.state === 'error' ? (
        <Button size="sm" variant="outline" onClick={retry}>
          {t('components.settings.notifications.server.retry', 'Try again')}
        </Button>
      ) : (
        <Select
          value={policy?.mode ?? ''}
          disabled={!policy || policy.overridden}
          onValueChange={(mode) => {
            if (isMobilePushDeliveryMode(mode)) {
              void update({ mobilePushMode: mode })
            }
          }}
        >
          <SelectTrigger id="mobile-push-content" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="full">{t('settings.mobilePush.full', 'Full')}</SelectItem>
            <SelectItem value="redacted">
              {t('settings.mobilePush.redacted', 'Redacted')}
            </SelectItem>
            <SelectItem value="disabled">{t('settings.mobilePush.off', 'Off')}</SelectItem>
          </SelectContent>
        </Select>
      )}
    </div>
  )
}
