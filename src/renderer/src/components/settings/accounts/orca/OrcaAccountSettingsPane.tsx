import { useState } from 'react'
import { BookOpen, Check, CircleUserRound, Cloud, Files, Info, Smartphone } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useOrcaProfileAuthStatusRefresh } from '@/components/orca-profiles/use-orca-profile-auth-status-refresh'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { OrcaProfileSignOutConfirmDialog } from '../../../orca-profiles/OrcaProfileSignOutConfirmDialog'
import { OrcaSignInButton, OrcaSignInWaitNotice } from '../../../orca-profiles/OrcaSignInProgress'
import { isOrcaCloudConsoleAvailable } from '../../../../../../shared/orca-cloud-console'
import {
  getDesktopReportingOrgIds,
  getOrcaCloudTeamCapabilities
} from '../../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { LinkedAccountsSettings } from './LinkedAccountsSettings'
import { OrcaConsoleRow } from './OrcaConsoleRow'
import { appStoreActions } from '@/store/actions'
import {
  getSettingsSyncAmbientDisplay,
  useSettingsSyncAmbientStatus
} from '../../settings-sync/use-settings-sync-ambient-status'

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
      'Sign in to extend Orca with cloud features, including Artifacts and Orca Relay.'
    )
  }
  return t('auto.components.settings.orcaAccount.checking', 'Checking account status…')
}

function AccountBenefit({
  icon: Icon,
  title,
  description,
  action,
  className
}: {
  icon: typeof Files
  title: string
  description: string
  action?: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <div className={cn('flex items-start gap-3', className)}>
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="space-y-1">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs leading-5 text-muted-foreground">{description}</p>
        {action ? <div className="pt-0.5">{action}</div> : null}
      </div>
    </div>
  )
}

/** An Orca account's row: who it is, Connected, its status line, then the row's actions. */
export function OrcaAccountHeader({
  name,
  connected,
  line,
  children
}: {
  name: string | undefined
  connected: boolean
  line: string
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-wrap items-center gap-4">
      <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <CircleUserRound className="size-5" />
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium">
            {name?.trim() || t('auto.components.settings.orcaAccount.account', 'Orca account')}
          </p>
          {connected ? (
            <Badge variant="outline" className="text-[11px] text-muted-foreground">
              <Check />
              {t('auto.components.settings.orcaAccount.connected', 'Connected')}
            </Badge>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground wrap-anywhere">{line}</p>
      </div>
      {children}
    </div>
  )
}

export function OrcaAccountSettingsPane(): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const authStatus = useAppStore((state) => state.orcaProfileAuthStatus)
  const signOut = appStoreActions.signOutCurrentOrcaProfile
  const [signOutOpen, setSignOutOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const connected = authStatus?.state === 'connected'
  const syncStatus = useSettingsSyncAmbientStatus(connected)
  const syncDisplay = getSettingsSyncAmbientDisplay(syncStatus, t)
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
      <div className="space-y-6">
        <OrcaAccountHeader
          name={authStatus?.cloud?.displayName}
          connected={connected}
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
        {isOrcaCloudConsoleAvailable(authStatus) ? <OrcaConsoleRow /> : null}
        {connected ? (
          <LinkedAccountsSettings hostId={LOCAL_EXECUTION_HOST_ID} hostName={null} />
        ) : null}

        <div className="space-y-4 border-t border-border/60 pt-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
            {t('auto.components.settings.orcaAccount.benefitsTitle', 'Included with your account')}
          </p>
          <div className="space-y-5">
            <div className="grid gap-5 md:grid-cols-2 md:gap-0 md:divide-x md:divide-border/60">
              <AccountBenefit
                icon={Files}
                className="md:pr-6"
                title={t('auto.components.settings.orcaAccount.artifactsTitle', 'Artifact sharing')}
                description={t(
                  'auto.components.settings.orcaAccount.artifactsDescription',
                  'Publish HTML and Markdown files, then manage every shared link from Orca.'
                )}
              />
              <AccountBenefit
                icon={Smartphone}
                className="md:pl-6"
                title={t('auto.components.settings.orcaAccount.relayTitle', 'Orca Relay')}
                description={t(
                  'auto.components.settings.orcaAccount.relayDescription',
                  'Connect Orca Mobile to this desktop across cellular or any Wi-Fi.'
                )}
              />
            </div>
            <div className="grid gap-5 border-t border-border/60 pt-5 md:grid-cols-2 md:gap-0 md:divide-x md:divide-border/60">
              <AccountBenefit
                icon={BookOpen}
                className="md:pr-6"
                title={t('auto.components.settings.orcaAccount.skillsTitle', 'Skill sharing')}
                description={t(
                  'auto.components.settings.orcaAccount.skillsDescription',
                  'Share one skill or a whole set behind an unlisted link, and install them on any machine you use.'
                )}
              />
              <AccountBenefit
                icon={Cloud}
                className="md:pl-6"
                title={t('auto.components.settings.orcaAccount.settingsSyncTitle', 'Settings Sync')}
                description={
                  connected && syncStatus?.cloudSnapshotAvailable && !syncStatus.enabled
                    ? t(
                        'auto.components.settings.orcaAccount.settingsSyncCloudFound',
                        'Synced settings were found in your Orca account. Review and bring them over to this computer.'
                      )
                    : t(
                        'auto.components.settings.orcaAccount.settingsSyncDescription',
                        'Sync portable preferences, terminal themes, and keyboard shortcuts across computers.'
                      )
                }
                action={
                  connected ? (
                    <div className="flex flex-wrap items-center gap-2">
                      {syncDisplay &&
                      syncStatus?.state !== 'disabled' &&
                      syncStatus?.state !== 'idle' ? (
                        <Badge variant={syncDisplay.badgeVariant}>{syncDisplay.label}</Badge>
                      ) : syncStatus?.cloudSnapshotAvailable ? (
                        <Badge variant="secondary">
                          {t('settings.settingsSync.badge.cloudFound', 'Cloud copy found')}
                        </Badge>
                      ) : null}
                      <Button
                        type="button"
                        variant="link"
                        size="inlineText"
                        onClick={() =>
                          useAppStore
                            .getState()
                            .openSettingsTarget({ pane: 'settings-sync', repoId: null })
                        }
                      >
                        {t(
                          'auto.components.settings.orcaAccount.openSettingsSync',
                          'Open Settings Sync'
                        )}
                      </Button>
                    </div>
                  ) : null
                }
              />
            </div>
          </div>
        </div>
      </div>

      <OrcaProfileSignOutConfirmDialog
        open={signOutOpen}
        onOpenChange={setSignOutOpen}
        onConfirm={() => void confirmSignOut()}
        signingOut={signingOut}
      />
    </>
  )
}
