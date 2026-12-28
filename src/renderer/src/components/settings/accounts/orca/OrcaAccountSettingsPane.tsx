import { useState } from 'react'
import { BookOpen, CircleUserRound, Files, Info, Smartphone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useOrcaProfileAuthStatusRefresh } from '@/components/orca-profiles/use-orca-profile-auth-status-refresh'
import {
  OrcaAccountAvatar,
  useOrcaAccountAvatar
} from '@/components/orca-profiles/OrcaAccountAvatar'
import { OrcaAccountAvatarSetting } from './OrcaAccountAvatarSetting'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { OrcaProfileSignOutConfirmDialog } from '../../../orca-profiles/OrcaProfileSignOutConfirmDialog'
import { OrcaSignInButton, OrcaSignInWaitNotice } from '../../../orca-profiles/OrcaSignInProgress'
import { isOrcaCloudConsoleAvailable } from '../../../../../../shared/orca-cloud-console'
import {
  getDesktopReportingOrgIds,
  getOrcaCloudTeamCapabilities
} from '../../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { connectorAskerInitials } from '#shared/connectors/connector-message-asker-view'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { SettingsNavigationRow } from '@/components/settings/form-controls/SettingsNavigationRow'
import { LinkedAccountsSettings } from './LinkedAccountsSettings'
import { OrcaConsoleRow } from './OrcaConsoleRow'
import { appStoreActions } from '@/store/actions'

export function accountStatusCopy(
  state: 'local' | 'unconfigured' | 'connected' | 'reconnect-required' | undefined,
  email: string | undefined,
  t: Translate = translate
): string {
  if (state === 'connected') {
    return email ?? t('auto.components.settings.orcaAccount.connected', 'Connected')
  }
  if (state === 'reconnect-required') {
    return t(
      'auto.components.settings.orcaAccount.reconnectRequired',
      'Your session expired. Sign in again to use cloud features.'
    )
  }
  if (state === 'unconfigured') {
    return t(
      'auto.components.settings.orcaAccount.unavailable',
      'Orca sign-in is unavailable in this build.'
    )
  }
  if (state === 'local') {
    return t(
      'auto.components.settings.orcaAccount.signedOut',
      'Sign in to use Artifacts, Orca Relay and other cloud features.'
    )
  }
  return t('auto.components.settings.orcaAccount.checking', 'Checking account status…')
}

/** An Orca account's row: who it is, its status line, then the row's actions. */
export function OrcaAccountHeader({
  avatarSrc = null,
  name,
  email,
  line,
  children
}: {
  avatarSrc?: string | null
  name: string | undefined
  email: string | undefined
  line: string
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const initials = connectorAskerInitials(name?.trim() || email || '')
  return (
    <div className="flex flex-wrap items-center gap-4">
      <div
        aria-hidden
        className="flex size-11 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-muted-foreground"
      >
        <OrcaAccountAvatar src={avatarSrc}>
          {initials || <CircleUserRound className="size-5" />}
        </OrcaAccountAvatar>
      </div>
      <div className="min-w-0 grow basis-48 space-y-1">
        <p className="text-sm font-medium wrap-anywhere">
          {name?.trim() || t('auto.components.settings.orcaAccount.account', 'Orca account')}
        </p>
        <p className="text-xs text-muted-foreground wrap-anywhere">{line}</p>
      </div>
      {children}
    </div>
  )
}

export function OrcaAccountSettingsPane(): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  const avatar = useOrcaAccountAvatar()
  const skillsAvailable = useAppStoreKey(
    'settings',
    (settings) => settings?.skillsPageAvailable === true
  )
  const signOut = appStoreActions.signOutCurrentOrcaProfile
  const [signOutOpen, setSignOutOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const connected = authStatus?.state === 'connected'
  const canConnect = authStatus?.configured === true
  const teamCapabilities = getOrcaCloudTeamCapabilities(authStatus)
  const policy = teamCapabilities?.teamPolicy
  const reportingOrgIds = getDesktopReportingOrgIds(teamCapabilities)
  const reportingTeams =
    authStatus?.organizations
      ?.filter(({ orgId }) => reportingOrgIds.includes(orgId))
      .map(({ name }) => name) ?? []
  const showReporting = reportingOrgIds.length > 0
  const reportingDetails = t(
    'auto.components.settings.orcaAccount.reportingDetails',
    'Device reporting details'
  )

  useOrcaProfileAuthStatusRefresh()

  const confirmSignOut = async (): Promise<void> => {
    if (signingOut) {
      return
    }
    setSigningOut(true)
    const result = await signOut()
    setSigningOut(false)
    if (result) {
      setSignOutOpen(false)
    }
  }

  return (
    <>
      <SettingsGroup>
        <div className="space-y-3 py-4">
          <OrcaAccountHeader
            avatarSrc={avatar.src}
            name={authStatus?.cloud?.displayName}
            email={connected ? authStatus.cloud?.email : undefined}
            line={accountStatusCopy(authStatus?.state, authStatus?.cloud?.email, t)}
          >
            {connected ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={signingOut}
                onClick={() => setSignOutOpen(true)}
              >
                {t('auto.components.settings.orcaAccount.signOut', 'Sign out')}
              </Button>
            ) : (
              <OrcaSignInButton size="sm" disabled={!canConnect}>
                {authStatus?.state === 'reconnect-required'
                  ? t('auto.components.settings.orcaAccount.signInAgain', 'Sign in again')
                  : t('auto.components.settings.orcaAccount.signIn', 'Sign in to Orca')}
              </OrcaSignInButton>
            )}
            {connected ? null : <OrcaSignInWaitNotice className="basis-full" />}
          </OrcaAccountHeader>

          {authStatus?.managedGate?.managed && (
            <p className="text-settings-detail text-muted-foreground">
              {t(
                'auto.components.settings.orcaAccount.mdmManaged',
                'Sign-in is required on this device by your organization.'
              )}
            </p>
          )}

          {policy && (
            <div className="flex items-center gap-1 text-settings-detail text-muted-foreground">
              <p>
                {t(
                  'auto.components.settings.orcaAccount.managed',
                  'Your team manages some Orca settings.'
                )}
              </p>
              {showReporting && (
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={reportingDetails}
                    >
                      <Info aria-hidden className="size-3.5" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="start"
                    aria-label={reportingDetails}
                    className="w-80 max-w-[calc(100vw-2rem)]"
                  >
                    <div className="space-y-2 p-3 text-sm">
                      <p>
                        {reportingTeams.length === reportingOrgIds.length
                          ? t(
                              'auto.components.settings.orcaAccount.deviceReportNamedViewers',
                              'Owners and admins at {{teams}} can view reports from this device.',
                              { teams: new Intl.ListFormat(locale).format(reportingTeams) }
                            )
                          : t(
                              'auto.components.settings.orcaAccount.deviceReportViewers',
                              'Team owners and admins can view reports from this device.'
                            )}
                      </p>
                      <p>
                        {t(
                          'auto.components.settings.orcaAccount.reportingDisclosure',
                          'The Devices view shows your Orca version, release channel, device name, platform, update status, required plugins Orca couldn’t install, and when the device last reported.'
                        )}
                      </p>
                    </div>
                  </PopoverContent>
                </Popover>
              )}
            </div>
          )}
        </div>
        {avatar.version && (
          <OrcaAccountAvatarSetting
            key={avatar.key}
            version={avatar.version}
            hasAvatar={Boolean(avatar.src)}
            disabled={signingOut}
          />
        )}
        {isOrcaCloudConsoleAvailable(authStatus) ? <OrcaConsoleRow /> : null}
      </SettingsGroup>

      {connected ? (
        <LinkedAccountsSettings hostId={LOCAL_EXECUTION_HOST_ID} hostName={null} />
      ) : null}

      <SettingsGroup
        title={t(
          'auto.components.settings.orcaAccount.benefitsTitle',
          'Included with your account'
        )}
      >
        <SettingsNavigationRow
          icon={<Files className="size-4" />}
          title={t('auto.components.settings.orcaAccount.artifactsTitle', 'Artifact sharing')}
          description={t(
            'auto.components.settings.orcaAccount.artifactsDescription',
            'Publish HTML and Markdown files as links anyone can open.'
          )}
          onClick={() => appStoreActions.openSettingsTarget({ pane: 'artifacts', repoId: null })}
        />
        <SettingsNavigationRow
          icon={<Smartphone className="size-4" />}
          title={t('auto.components.settings.orcaAccount.relayTitle', 'Orca Relay')}
          description={t(
            'auto.components.settings.orcaAccount.relayDescription',
            'Reach this desktop from your phone on any network.'
          )}
          onClick={() => appStoreActions.openSettingsTarget({ pane: 'mobile', repoId: null })}
        />
        {skillsAvailable ? (
          <SettingsNavigationRow
            icon={<BookOpen className="size-4" />}
            title={t('auto.components.settings.orcaAccount.skillsTitle', 'Skill sharing')}
            description={t(
              'auto.components.settings.orcaAccount.skillsDescription',
              'Send skills by link and install them on other devices.'
            )}
            onClick={() =>
              appStoreActions.openSettingsTarget({ pane: 'share-skills', repoId: null })
            }
          />
        ) : null}
      </SettingsGroup>

      <OrcaProfileSignOutConfirmDialog
        open={signOutOpen}
        onOpenChange={setSignOutOpen}
        onConfirm={() => void confirmSignOut()}
        signingOut={signingOut}
      />
    </>
  )
}
