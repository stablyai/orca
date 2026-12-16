import { Import, Loader2, RefreshCw } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { formatCookieRefreshSourceLabel } from '@/lib/browser/cookies/browser-cookie-refresh'
import type { BrowserCookieFileImportTarget } from '@/store/slices/browser/profiles/browser-profile-slice-contract'
import type { BrowserPageCookieImportRoute } from '@/store/slices/browser/browser-slice-contract'
import type { BrowserCookieRefreshSource } from '../../../../../../shared/browser/cookies/browser-cookie-refresh'

export type DetectedBrowserEntry = {
  family: string
  label: string
  profiles: { name: string; directory: string; account?: string }[]
  selectedProfile: string
}

export type BrowserToolbarImportCookiesProps = {
  browserPageId: string
  /** Cookies always land in the page's current profile. */
  effectiveProfileId: string
  detectedBrowsers: DetectedBrowserEntry[]
  detectedBrowsersLoaded: boolean
  onFetchDetectedBrowsers: () => void
  browserSessionImportState: { profileId: string; status: string } | null | undefined
  /** The page's own jar, which the import fills. */
  pageRoute: BrowserPageCookieImportRoute
  /** Reads the page's site, offered as "only this site"; null on pages without one. */
  readPageSite: () => string | null
  /** The search picker the row opens, anchored to the ⋯ button. */
  pickerOpen: boolean
  onPickerOpenChange: (open: boolean) => void
  onImportFromBrowser: (browserFamily: string, browserProfile?: string) => void
  onImportFromFile: (target: BrowserCookieFileImportTarget) => Promise<void> | void
  refreshSource?: BrowserCookieRefreshSource | null
  isRefreshingCookies?: boolean
  onRefreshCookies?: () => void
}

const keepFocusOffMenuTrigger = (): void => {}

/** Import browser data… sits at the top of the ⋯ menu: without logins the browser is of little use. */
export function BrowserToolbarImportCookiesItem({
  effectiveProfileId,
  browserSessionImportState,
  onPickerOpenChange,
  refreshSource,
  isRefreshingCookies = false,
  onRefreshCookies,
  deferUntilClose
}: Pick<
  BrowserToolbarImportCookiesProps,
  | 'effectiveProfileId'
  | 'browserSessionImportState'
  | 'onPickerOpenChange'
  | 'refreshSource'
  | 'isRefreshingCookies'
  | 'onRefreshCookies'
> & {
  deferUntilClose: (action: () => void) => void
}): React.JSX.Element {
  const t = useTranslate()
  const busy =
    isRefreshingCookies ||
    (browserSessionImportState?.profileId === effectiveProfileId &&
      browserSessionImportState.status === 'importing')
  const refreshLabel = refreshSource
    ? t('browser.cookieRefresh.menuItem', 'Refresh from {{source}}', {
        source: formatCookieRefreshSourceLabel(refreshSource, true)
      })
    : null
  return (
    <>
      <DropdownMenuItem
        disabled={busy}
        data-contextual-tour-target="browser-import-cookies-control"
        onSelect={() => {
          // The dialog opens now and takes focus; returning it to ⋯ as the menu closes would dismiss it.
          deferUntilClose(keepFocusOffMenuTrigger)
          onPickerOpenChange(true)
        }}
      >
        <Import className="size-3.5" />
        {t('browser.import.menuItem', 'Import browser data…')}
      </DropdownMenuItem>
      {refreshLabel && onRefreshCookies ? (
        <DropdownMenuItem disabled={busy} title={refreshLabel} onSelect={onRefreshCookies}>
          {isRefreshingCookies ? (
            <Loader2 className="size-3.5 shrink-0 animate-spin" />
          ) : (
            <RefreshCw className="size-3.5 shrink-0" />
          )}
          <span className="min-w-0 truncate">{refreshLabel}</span>
        </DropdownMenuItem>
      ) : null}
    </>
  )
}
