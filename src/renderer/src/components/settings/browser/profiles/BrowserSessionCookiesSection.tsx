import { useId, useState } from 'react'
import { useGoogleCookieClear } from './use-google-cookie-clear'
import { useProfileCookieClear } from './use-profile-cookie-clear'
import type { BrowserSessionHostOption } from './browser-session-host-selection'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { Plus } from 'lucide-react'
import type { BrowserSessionProfile } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { Switch } from '../../../ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '../../section-layout/SettingsGroup'
import { cn } from '@/lib/class-names'
import { BrowserProfileRow, type BrowserProfileRowProps } from './BrowserProfileRow'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { useTranslate } from '@/i18n/use-translate'
import { getBrowserPaneSettingKeywords } from '../browser-pane-search'
import { useIsCookieRefreshActive } from '../../../browser-pane/assemble-chrome/profile-routing/use-browser-cookie-refresh'

type BrowserSessionCookiesSectionProps = {
  defaultProfile: BrowserSessionProfile | undefined
  nonDefaultProfiles: BrowserSessionProfile[]
  detectedBrowsers: BrowserProfileRowProps['detectedBrowsers']
  importState: BrowserProfileRowProps['importState']
  hostOptions: readonly BrowserSessionHostOption[]
  selectedHostId: ExecutionHostId
  defaultProfileId: string
  onAddProfile: () => void
  onSelectHost: (hostId: ExecutionHostId) => void
  onChangeDefaultProfile: (profileId: string) => void
  suggestSignInImport: boolean
  onToggleSuggestSignInImport: () => void
}

export function BrowserSessionCookiesSection({
  defaultProfile,
  nonDefaultProfiles,
  detectedBrowsers,
  importState,
  hostOptions,
  selectedHostId,
  defaultProfileId,
  onAddProfile,
  onSelectHost,
  onChangeDefaultProfile,
  suggestSignInImport,
  onToggleSuggestSignInImport
}: BrowserSessionCookiesSectionProps): React.JSX.Element {
  const t = useTranslate()
  const hostId = useId()
  const defaultSelectId = useId()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const builtIn: BrowserSessionProfile = defaultProfile ?? {
    id: 'default',
    scope: 'default',
    partition: '',
    label: t('auto.components.settings.BrowserPane.4399c77caa', 'Default'),
    source: null
  }
  const profiles = [builtIn, ...nonDefaultProfiles]
  const activeProfileId = selectedId ?? defaultProfileId
  const activeProfile = profiles.find((profile) => profile.id === activeProfileId)
  const googleCookieClear = useGoogleCookieClear(
    selectedHostId,
    activeProfileId,
    activeProfile?.label
  )
  const selectedHost = hostOptions.find((host) => host.id === selectedHostId) ?? hostOptions[0]
  const parsedSelectedHost = parseExecutionHostId(selectedHost?.id)
  const sshRoute =
    parsedSelectedHost?.kind === 'ssh' && selectedHost
      ? { sshTargetId: parsedSelectedHost.targetId, hostLabel: selectedHost.label }
      : null
  const importDestinationRoute =
    parsedSelectedHost?.kind === 'ssh' && selectedHost
      ? ({
          kind: 'ssh',
          sshTargetId: parsedSelectedHost.targetId,
          hostLabel: selectedHost.label
        } as const)
      : parsedSelectedHost?.kind === 'runtime' && selectedHost
        ? ({
            kind: 'remote-runtime',
            hostLabel: selectedHost.label,
            environmentId: parsedSelectedHost.environmentId
          } as const)
        : ({ kind: 'local' } as const)
  const profileCookieClear = useProfileCookieClear(
    selectedHost ?? { id: selectedHostId, kind: 'local', label: '' },
    activeProfileId,
    translateBrowserSessionProfileLabel(
      activeProfile?.label || (activeProfileId === 'default' ? 'Default' : 'Browser profile'),
      activeProfileId,
      t
    )
  )
  const activeProfileRefreshing = useIsCookieRefreshActive({
    profileId: activeProfileId,
    destinationRoute: importDestinationRoute
  })
  return (
    <SearchableSetting
      id="browser-session-cookies"
      title={t('auto.components.settings.BrowserPane.bc44903d30', 'Session & cookies')}
      description={t(
        'auto.components.settings.BrowserPane.aa1074bfe9',
        'Manage browser profiles and import cookies from Chrome, Edge, Comet, or other browsers.'
      )}
      keywords={getBrowserPaneSettingKeywords('sessionCookies')}
      className="space-y-3 py-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 grow basis-44 space-y-0.5">
          <Label>{t('auto.components.settings.BrowserPane.ddd634b250', 'Session & cookies')}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'browser.profileCookieClear.chooseProfile',
              'Select a profile to manage its cookies. This keeps your default for new tabs unchanged.'
            )}
          </p>
        </div>
        <Button variant="outline" size="xs" onClick={onAddProfile} className="shrink-0 gap-1.5">
          <Plus className="size-3" />
          {t('auto.components.settings.BrowserPane.549f28cf10', 'Add profile')}
        </Button>
      </div>

      {hostOptions.length > 1 ? (
        <div
          data-settings-row=""
          className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border/70 px-3 py-2"
        >
          <div className="min-w-0 grow basis-32 space-y-0.5">
            <Label htmlFor={hostId}>
              {t('auto.components.settings.BrowserPane.5e19a692f7', 'Host')}
            </Label>
            <p className="wrap-anywhere text-2xs text-muted-foreground">
              {selectedHost?.detail ??
                t(
                  'auto.components.settings.BrowserPane.6480776a03',
                  'Browser profiles for the selected host.'
                )}
            </p>
          </div>
          <Select
            value={selectedHostId}
            onValueChange={(value) => onSelectHost(value as ExecutionHostId)}
          >
            <SelectTrigger id={hostId} size="sm" className="max-w-[min(100%,12rem)]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {hostOptions.map((host) => (
                <SelectItem key={host.id} value={host.id}>
                  {host.kind === 'ssh'
                    ? t('browser.profileCookieClear.sshHostOption', '{{host}} (SSH)', {
                        host: host.label
                      })
                    : host.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Label htmlFor={defaultSelectId}>
          {t('browser.profileCookieClear.defaultForTabs', 'Default profile for new tabs')}
        </Label>
        <Select value={defaultProfileId} onValueChange={onChangeDefaultProfile}>
          <SelectTrigger id={defaultSelectId} size="sm" className="max-w-[min(100%,12rem)]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {profiles.map((profile) => (
              <SelectItem key={profile.id} value={profile.id}>
                {translateBrowserSessionProfileLabel(profile.label, profile.id, t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div
        className={cn(
          'space-y-2',
          profiles.length > SETTINGS_GROUP_SCROLL_ROW_LIMIT &&
            'max-h-[22rem] scrollbar-sleek scrollbar-sleek-persistent overflow-y-auto overscroll-contain'
        )}
      >
        {profiles.map((profile) => (
          <BrowserProfileRow
            key={profile.id}
            profile={profile}
            detectedBrowsers={detectedBrowsers}
            importState={importState}
            isActive={activeProfileId === profile.id}
            onSelect={() => setSelectedId(profile.id)}
            sshRoute={sshRoute}
            destinationRoute={importDestinationRoute}
            clearingCookies={activeProfileId === profile.id && profileCookieClear.busy}
          />
        ))}
      </div>
      <div className="flex items-center justify-between gap-3 pt-3">
        <div className="min-w-0 space-y-0.5">
          <Label htmlFor="browser-suggest-sign-in-import">
            {t('browser.signInImport.settingLabel', 'Suggest importing logins on sign-in pages')}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'browser.signInImport.settingDescription',
              'On sign-in pages, offer to import newer cookies for that site from another local browser.'
            )}
          </p>
        </div>
        <Switch
          id="browser-suggest-sign-in-import"
          checked={suggestSignInImport}
          onCheckedChange={onToggleSuggestSignInImport}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-3">
        <div className="min-w-0 grow basis-48 space-y-0.5">
          <Label>{t('browser.profileCookieClear.label', 'Cookies')}</Label>
          <p className="text-xs text-muted-foreground">{profileCookieClear.rowText}</p>
          {profileCookieClear.available ? null : (
            <p className="text-xs text-muted-foreground">
              {t(
                'browser.profileCookieClear.unavailable',
                'Unavailable for this profile on the selected host.'
              )}
            </p>
          )}
        </div>
        <Button
          variant="destructive"
          size="xs"
          className="shrink-0"
          disabled={
            !activeProfile ||
            !profileCookieClear.available ||
            profileCookieClear.busy ||
            activeProfileRefreshing
          }
          onClick={() => void profileCookieClear.onClick()}
        >
          {t('browser.profileCookieClear.action', 'Clear cookies…')}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-3">
        <div className="min-w-0 grow basis-48 space-y-0.5">
          <Label>{t('browser.googleCookieClear.fe3f6e1721', 'Google cookies')}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'browser.googleCookieClear.explanationUpdated',
              'Orca imports Google session cookies and skips device-bound integrity cookies. If Google is stuck on the wrong account or keeps signing you out, clear Google cookies from the selected profile, then sign in again. Other sites stay signed in.'
            )}
          </p>
          {googleCookieClear.available === false ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'browser.googleCookieClear.unavailable',
                'Unavailable for this profile on the selected host.'
              )}
            </p>
          ) : null}
        </div>
        <Button
          variant="destructive"
          size="xs"
          className="shrink-0"
          disabled={!activeProfile || !googleCookieClear.available || googleCookieClear.busy}
          onClick={() => void googleCookieClear.onClick()}
        >
          {t('browser.googleCookieClear.action', 'Clear Google cookies…')}
        </Button>
      </div>
    </SearchableSetting>
  )
}
