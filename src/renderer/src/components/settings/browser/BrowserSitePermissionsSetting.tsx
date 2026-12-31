// @protected-copy: saved site permission choices.
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { BrowserSessionProfile } from '#shared/browser/workspaces/browser-workspace-types'
import {
  BROWSER_SITE_PERMISSIONS,
  browserExternalAppPermissionScheme,
  isBrowserExternalAppPermission,
  isBrowserSitePermissionDecision,
  type BrowserSitePermissionEntry,
  type BrowserSitePermissionKey
} from '#shared/browser/site-settings/browser-site-permission'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import {
  browserExternalAppPermissionLabel,
  browserSitePermissionLabel,
  browserSitePermissionSiteName
} from '../../browser-pane/page-prompts/browser-site-permission-copy'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '../section-layout/SettingsGroup'
import { cn } from '@/lib/class-names'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { getBrowserSitePermissionsSearchEntry } from './browser-site-permissions-search'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { appStoreActions } from '@/store/actions'

// Permissions in prompt order, then apps by scheme; apps can't be blocked, only asked again.
function sitePermissionRows(
  entry: BrowserSitePermissionEntry,
  t: Translate
): { permission: BrowserSitePermissionKey; label: string; canBlock: boolean }[] {
  const permissions = BROWSER_SITE_PERMISSIONS.filter((permission) => entry.decisions[permission])
  // One shared prefix, so key order is scheme order.
  const apps = Object.keys(entry.decisions).filter(isBrowserExternalAppPermission).sort()
  return [
    ...permissions.map((permission) => ({
      permission,
      label: browserSitePermissionLabel(permission, t),
      canBlock: true
    })),
    ...apps.map((permission) => ({
      permission,
      label: browserExternalAppPermissionLabel(browserExternalAppPermissionScheme(permission), t),
      canBlock: false
    }))
  ]
}

function SitePermissionRow({
  entry,
  permission,
  label,
  canBlock,
  onChange
}: {
  entry: BrowserSitePermissionEntry
  permission: BrowserSitePermissionKey
  label: string
  canBlock: boolean
  onChange: (permission: BrowserSitePermissionKey, value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const decision = entry.decisions[permission]
  const allowLabel = t('settings.browser.sitePermissions.allow', 'Allow')
  const blockLabel = t('settings.browser.sitePermissions.block', 'Block')
  const askLabel = t('settings.browser.sitePermissions.ask', 'Ask again')
  const selectedDecisionLabel =
    decision === 'allow' ? allowLabel : decision === 'block' ? blockLabel : undefined
  return (
    <SettingsRow
      label={<span className="min-w-0 wrap-break-word">{label}</span>}
      control={
        <Select value={decision} onValueChange={(value) => onChange(permission, value)}>
          <SelectTrigger size="sm" className="min-w-28 max-w-full" aria-label={label}>
            {selectedDecisionLabel ? (
              <SelectValue className="min-w-0">
                <span className="min-w-0 truncate">{selectedDecisionLabel}</span>
              </SelectValue>
            ) : (
              <SelectValue />
            )}
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value="allow">{allowLabel}</SelectItem>
            {canBlock ? <SelectItem value="block">{blockLabel}</SelectItem> : null}
            <SelectItem value="ask">{askLabel}</SelectItem>
          </SelectContent>
        </Select>
      }
    />
  )
}

const NO_PROFILES: readonly BrowserSessionProfile[] = []

/** Remembered answers live on this computer, so only its own browser profiles are listed. */
export function BrowserSitePermissionsSetting(): React.JSX.Element {
  const t = useTranslate()
  const profiles = useAppStoreEntry(
    'browserSessionProfilesByHostId',
    LOCAL_EXECUTION_HOST_ID,
    (entry) => entry ?? NO_PROFILES
  )
  const fetchBrowserSessionProfiles = appStoreActions.fetchBrowserSessionProfiles
  const [selectedProfileId, setSelectedProfileId] = useState('default')
  const profileId = profiles.some((profile) => profile.id === selectedProfileId)
    ? selectedProfileId
    : 'default'
  // Tag rows by profile so previous-profile permissions cannot be shown or edited.
  const [loaded, setLoaded] = useState<{
    profileId: string
    entries: BrowserSitePermissionEntry[]
  } | null>(null)
  const entries = loaded?.profileId === profileId ? loaded.entries : null
  const searchEntry = getBrowserSitePermissionsSearchEntry()
  const selectedProfile =
    profiles.length > 1 ? profiles.find((profile) => profile.id === profileId) : undefined
  const selectedProfileLabel = selectedProfile
    ? translateBrowserSessionProfileLabel(selectedProfile.label, selectedProfile.id, t)
    : undefined

  // Startup may load server profiles; this computer’s permissions need local profiles explicitly.
  useEffect(() => {
    void fetchBrowserSessionProfiles(LOCAL_EXECUTION_HOST_ID)
  }, [fetchBrowserSessionProfiles])

  useEffect(() => {
    let disposed = false
    void window.api.browser
      .sitePermissionsList({ profileId })
      .then((nextEntries) => {
        if (!disposed) {
          setLoaded({ profileId, entries: nextEntries })
        }
      })
      .catch(() => {})
    return () => {
      disposed = true
    }
  }, [profileId])

  const changeDecision = (origin: string, permission: BrowserSitePermissionKey, value: string) => {
    const writtenProfileId = profileId
    void window.api.browser
      .sitePermissionsSet({
        profileId: writtenProfileId,
        origin,
        permission,
        decision: isBrowserSitePermissionDecision(value) ? value : null
      })
      .then(({ entries: nextEntries, saved }) => {
        // Late writes must not replace the newly selected profile’s rows.
        setLoaded((current) =>
          current?.profileId === writtenProfileId
            ? { profileId: writtenProfileId, entries: nextEntries }
            : current
        )
        if (!saved) {
          toast.error(
            t(
              'settings.browser.sitePermissions.unsaved',
              "This change applies now but couldn't be saved. It may be lost when you quit Orca."
            )
          )
        }
      })
      .catch(() => {
        toast.error(
          t(
            'settings.browser.sitePermissions.changeFailed',
            "Couldn't change this permission. Try again."
          )
        )
      })
  }

  return (
    <SearchableSetting
      id="browser-site-permissions"
      {...searchEntry}
      className="@container/site-permissions space-y-3 py-3"
    >
      <div className="flex flex-col gap-x-3 gap-y-2 @[26rem]/site-permissions:flex-row @[26rem]/site-permissions:items-center @[26rem]/site-permissions:justify-between">
        <div className="min-w-0 flex-1 space-y-0.5">
          <Label className="block wrap-break-word">{searchEntry.title}</Label>
          <p className="text-xs text-muted-foreground">{searchEntry.description}</p>
        </div>
        {profiles.length > 1 ? (
          <Select value={profileId} onValueChange={setSelectedProfileId}>
            <SelectTrigger
              size="sm"
              className="max-w-full min-w-0 shrink-0 self-start @[26rem]/site-permissions:max-w-48 @[26rem]/site-permissions:self-auto"
              title={selectedProfileLabel}
              aria-label={t('settings.browser.sitePermissions.profile', 'Browser profile')}
            >
              {selectedProfileLabel ? (
                <SelectValue className="min-w-0">
                  <span className="min-w-0 truncate">{selectedProfileLabel}</span>
                </SelectValue>
              ) : (
                <SelectValue />
              )}
            </SelectTrigger>
            <SelectContent align="end">
              {profiles.map((profile) => (
                <SelectItem key={profile.id} value={profile.id}>
                  {translateBrowserSessionProfileLabel(profile.label, profile.id, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </div>

      {entries?.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.browser.sitePermissions.empty',
            'No sites have been allowed or blocked yet.'
          )}
        </p>
      ) : null}
      {entries && entries.length > 0 ? (
        <div
          className={cn(
            'space-y-2',
            // Past five sites the cards scroll under the header, at about five and a half cards.
            entries.length > SETTINGS_GROUP_SCROLL_ROW_LIMIT &&
              'max-h-[30rem] scrollbar-sleek scrollbar-sleek-persistent overflow-y-auto overscroll-contain'
          )}
        >
          {entries.map((entry) => (
            <div key={entry.origin} className="rounded-md border border-border/70 px-3 py-1">
              <p className="truncate pt-2 text-sm font-medium" title={entry.origin}>
                {browserSitePermissionSiteName(entry.origin, t)}
              </p>
              {sitePermissionRows(entry, t).map(({ permission, label, canBlock }) => (
                <SitePermissionRow
                  key={permission}
                  entry={entry}
                  permission={permission}
                  label={label}
                  canBlock={canBlock}
                  onChange={(changed, value) => changeDecision(entry.origin, changed, value)}
                />
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </SearchableSetting>
  )
}
