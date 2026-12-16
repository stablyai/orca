import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { useProfileCookieClear } from '@/components/settings/browser/profiles/use-profile-cookie-clear'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

export function BrowserCookieRecoveryButton({
  profileId,
  recoveryId,
  sshTargetId
}: {
  profileId: string
  recoveryId: string
  sshTargetId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const label = useAppStoreKey(
    'browserSessionProfilesByHostId',
    (byHost) => byHost[LOCAL_EXECUTION_HOST_ID]?.find((profile) => profile.id === profileId)?.label
  )
  const sshLabel = useAppStoreKey(
    'sshTargetLabels',
    (labels) => sshTargetId && labels.get(sshTargetId)
  )
  const clear = useProfileCookieClear(
    sshTargetId
      ? { kind: 'ssh', id: toSshExecutionHostId(sshTargetId), label: sshLabel || sshTargetId }
      : { kind: 'local', id: LOCAL_EXECUTION_HOST_ID, label: '' },
    profileId,
    translateBrowserSessionProfileLabel(label, profileId, t),
    { recoveryId, sshTargetId }
  )
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={clear.busy}
      onClick={() => void clear.onClick()}
    >
      {t('browser.profileCookieClear.action', 'Clear cookies…')}
    </Button>
  )
}
