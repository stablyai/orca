import { CircleUserRound } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { OrcaSignInButton, OrcaSignInWaitNotice } from '../../orca-profiles/OrcaSignInProgress'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { orcaCloudSignedOutLine, type OrcaCloudSignedOutScope } from './orca-cloud-signed-out-scope'

/**
 * The signed-out row for every Settings › Orca Cloud page. Its own module so pages outside
 * OrcaCloudSettingsPanes (Cloud agent sign-ins) can share it without pulling in every pane.
 *
 * One compact row, not a centred card: the page header already names the page, so the row says what
 * this page shows once signed in, and its button is the only sign-in instruction. Sign-in runs in
 * the browser while this pane stays open; once connected the page's gate swaps the row for the page.
 */
export function OrcaCloudSignedOutNotice({
  scope,
  onConnected
}: {
  /** The page this stands in for; names what becomes available. Omitted: a generic line. */
  scope?: OrcaCloudSignedOutScope
  /** For a page whose data isn't keyed to the auth status: read again once signed in. */
  onConnected?: () => void
} = {}): React.JSX.Element {
  const t = useTranslate()
  const reconnect = useAppStore((s) => s.orcaProfileAuthStatus?.state === 'reconnect-required')
  return (
    <SettingsGroup>
      <div
        data-testid="orca-cloud-signed-out"
        data-scope={scope ?? 'default'}
        className="flex items-start gap-3 py-3"
      >
        <CircleUserRound className="mt-2 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1 space-y-2">
          {/* Wraps the button under the line in a narrow settings column instead of squeezing it. */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="min-w-48 flex-1 space-y-0.5">
              {reconnect ? (
                <p className="text-sm font-medium">
                  {t('settings.orcaCloud.signedOut.sessionExpired', 'Your Orca session expired.')}
                </p>
              ) : null}
              <p className="text-xs leading-5 text-muted-foreground">
                {orcaCloudSignedOutLine(scope, t)}
              </p>
            </div>
            <OrcaSignInButton size="sm" className="shrink-0" onConnected={onConnected}>
              {reconnect
                ? t('auto.components.settings.orcaAccount.signInAgain', 'Sign in again')
                : t('auto.components.settings.orcaAccount.signIn', 'Sign in to Orca')}
            </OrcaSignInButton>
          </div>
          <OrcaSignInWaitNotice />
        </div>
      </div>
    </SettingsGroup>
  )
}
