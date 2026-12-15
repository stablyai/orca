import { Check, Plus, RefreshCw, UserRound } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { BrowserPageCookieImportRoute } from '@/store/slices/browser/browser-slice-contract'
import { pageCookieImportHostId } from '@/store/slices/browser/profiles/browser-page-cookie-import-route'
import { refreshChromeProfileCookies } from '@/lib/browser/cookies/refresh-chrome-profile-cookies'
import { useTranslate } from '@/i18n/use-translate'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { BROWSER_FAMILY_LABELS } from '../../../../../../shared/browser/browser-family-labels'
import type { BrowserSessionProfile } from '../../../../../../shared/browser/workspaces/browser-workspace-types'

export type BrowserToolbarProfileSubProps = {
  browserPageId: string
  allProfiles: BrowserSessionProfile[]
  effectiveProfileId: string
  /** The page's own route: pending imports and refresh target its jar, not another host's same-id profile. */
  pageRoute: BrowserPageCookieImportRoute
  canRefreshFromChrome: boolean
  onSwitchProfile: (profileId: string | null) => void
  onNewProfile: () => void
  /** Set while a switch is in flight; the host refuses a second one meanwhile. */
  switching?: boolean
}

/** Which profile the page's browsing session uses. Cookie import has its own top-level row. */
export function BrowserToolbarProfileSub({
  browserPageId,
  allProfiles,
  effectiveProfileId,
  pageRoute,
  canRefreshFromChrome,
  onSwitchProfile,
  onNewProfile,
  switching = false
}: BrowserToolbarProfileSubProps): React.JSX.Element {
  const t = useTranslate()
  const hostId = pageCookieImportHostId(pageRoute)!
  const currentProfile = allProfiles.find((profile) => profile.id === effectiveProfileId)
  // The page's own host: another host's same-id profile must not disable this refresh.
  const isImporting = useAppStoreKey('browserSessionImportStateByHostId', (byHostId) => {
    const pending = byHostId?.[hostId]
    return pending?.profileId === effectiveProfileId && pending.status === 'importing'
  })
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={switching}>
        <UserRound className="size-3.5" />
        <span className="shrink-0">{t('browser.toolbar.profile', 'Profile')}</span>
        <span className="-me-1 min-w-0 flex-1 truncate ps-2 text-end text-xs text-muted-foreground">
          {translateBrowserSessionProfileLabel(currentProfile?.label, effectiveProfileId)}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent
          scrollable
          className="w-56"
          data-browser-page-menu-id={browserPageId}
        >
          {allProfiles.map((profile) => {
            const isSelectedProfile = profile.id === effectiveProfileId
            return (
              <DropdownMenuItem
                key={profile.id}
                onSelect={() => onSwitchProfile(profile.id === 'default' ? null : profile.id)}
              >
                <Check
                  className={`size-3.5 shrink-0 ${isSelectedProfile ? 'opacity-100' : 'opacity-0'}`}
                />
                <span className="truncate">
                  {translateBrowserSessionProfileLabel(profile.label, profile.id)}
                </span>
                {profile.source?.browserFamily && (
                  <span className="ml-auto pl-2 text-2xs text-muted-foreground">
                    {BROWSER_FAMILY_LABELS[profile.source.browserFamily] ??
                      profile.source.browserFamily}
                  </span>
                )}
              </DropdownMenuItem>
            )
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onNewProfile}>
            <Plus className="size-3.5" />
            {t('auto.components.browser.pane.BrowserToolbarMenu.cf7cdc67ef', 'New Profile…')}
          </DropdownMenuItem>
          {canRefreshFromChrome && currentProfile?.source?.chromeProfile && (
            <DropdownMenuItem
              disabled={isImporting}
              onSelect={() => void refreshChromeProfileCookies(currentProfile, hostId)}
            >
              <RefreshCw className="size-3.5" />
              {t('browser.cookieImport.refreshChrome', 'Refresh from Chrome')}
            </DropdownMenuItem>
          )}
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  )
}
