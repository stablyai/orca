import { CircleUserRound } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { OrcaSignInButton, OrcaSignInWaitNotice } from '../../orca-profiles/OrcaSignInProgress'
import { CloudEmptyState } from './CloudEmptyState'
import { SettingsGroup } from '../section-layout/SettingsGroup'

/**
 * The one signed-out card for every Settings › Orca Cloud page. Its own module so pages outside
 * OrcaCloudSettingsPanes (Cloud agent sign-ins) can share it without pulling in every pane.
 */
export function OrcaCloudSignedOutNotice({
  onConnected
}: {
  /** For a page whose data isn't keyed to the auth status: read again once signed in. */
  onConnected?: () => void
} = {}): React.JSX.Element {
  const t = useTranslate()
  const reconnect = useAppStore((s) => s.orcaProfileAuthStatus?.state === 'reconnect-required')
  return (
    <SettingsGroup>
      <CloudEmptyState
        icon={CircleUserRound}
        title={
          reconnect
            ? t('settings.orcaCloud.signedOut.reconnectTitle', 'Sign in again')
            : t('auto.components.settings.cloudApi.signedOut.title', 'Sign in to Orca')
        }
        description={
          reconnect
            ? t(
                'auto.components.settings.orcaAccount.reconnectRequired',
                'Your session expired. Sign in again to use Orca Cloud.'
              )
            : t(
                'settings.orcaCloud.signedOut.body',
                'Orca Cloud settings belong to your Orca account. Sign in to manage them.'
              )
        }
        action={
          <div className="flex flex-col items-center gap-2">
            <OrcaSignInButton size="sm" onConnected={onConnected}>
              {reconnect
                ? t('auto.components.settings.orcaAccount.signInAgain', 'Sign in again')
                : t('auto.components.settings.orcaAccount.signIn', 'Sign in to Orca')}
            </OrcaSignInButton>
            <OrcaSignInWaitNotice />
          </div>
        }
      />
    </SettingsGroup>
  )
}
