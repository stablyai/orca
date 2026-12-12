import { useState } from 'react'
import { Import, Loader2, RefreshCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type {
  BrowserCookieImportSummary,
  BrowserSessionProfile
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { Button } from '../../../ui/button'
import type { BrowserSshPageCookieImportRoute } from '@/store/slices/browser/browser-slice-contract'
import { useAppStore } from '../../../../store/index'
import '../../../../../../shared/orca-profiles/constants'
import { BROWSER_FAMILY_LABELS } from '../../../../../../shared/browser/browser-family-labels'
import { formatUiCoarseRelativeTime } from '@/i18n/relative-time-format'
import { useTranslate } from '@/i18n/use-translate'
import { formatCookieRefreshSourceLabel } from '@/lib/browser/cookies/browser-cookie-refresh'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { useBrowserCookieRefresh } from '../../../browser-pane/assemble-chrome/profile-routing/use-browser-cookie-refresh'
import { BrowserDataImportDialog } from '../../../browser-pane/import/BrowserDataImportDialog'
import type {
  BrowserImportDestinationRoute,
  DetectedImportBrowser
} from '../../../browser-pane/import/browser-data-import-model'

export type BrowserProfileRowProps = {
  profile: BrowserSessionProfile
  detectedBrowsers: DetectedImportBrowser[]
  importState: {
    profileId: string
    status: 'idle' | 'importing' | 'success' | 'error'
    summary: BrowserCookieImportSummary | null
    error: string | null
  } | null
  isActive: boolean
  onSelect: () => void
  /** Settings' selected host when it is an SSH host: imports fill that host's jar. */
  sshRoute?: BrowserSshPageCookieImportRoute | null
  destinationRoute?: BrowserImportDestinationRoute
  clearingCookies?: boolean
}

export function BrowserProfileRow({
  profile,
  importState,
  isActive,
  onSelect,
  sshRoute = null,
  destinationRoute,
  clearingCookies = false
}: BrowserProfileRowProps): React.JSX.Element {
  const t = useTranslate()
  const [importOpen, setImportOpen] = useState(false)
  const isImporting = importState?.profileId === profile.id && importState.status === 'importing'
  const {
    source: refreshSource,
    loadedAt: refreshLoadedAt,
    refreshing: isRefreshing,
    refresh: handleRefresh
  } = useBrowserCookieRefresh({
    profileId: profile.id,
    destinationRoute,
    enabled: true,
    onChooseSource: () => setImportOpen(true)
  })

  const sourceLabel = (() => {
    if (refreshSource) {
      const scope = refreshSource.allSites
        ? t('browser.cookieRefresh.rowAllSites', 'all sites')
        : t('browser.cookieRefresh.rowSiteCount', '{{count}} sites', {
            count: refreshSource.siteCount,
            defaultValue_one: '{{count}} site'
          })
      const ts = Math.max(refreshSource.lastImportAt, refreshSource.lastRefreshedAt ?? 0)
      const diffMs = Math.min(0, ts - refreshLoadedAt)
      const time =
        Math.abs(diffMs) < 60_000
          ? t('browser.cookieRefresh.justNow', 'just now')
          : formatUiCoarseRelativeTime(diffMs)
      const when =
        refreshSource.lastRefreshedAt !== null &&
        refreshSource.lastRefreshedAt >= refreshSource.lastImportAt
          ? t('browser.cookieRefresh.rowRefreshed', 'refreshed {{time}}', { time })
          : t('browser.cookieRefresh.rowImported', 'imported {{time}}', { time })
      return t('browser.cookieRefresh.rowSummary', '{{source}} · {{scope}} · {{when}}', {
        source: formatCookieRefreshSourceLabel(refreshSource),
        scope,
        when
      })
    }
    return profile.source
      ? `${BROWSER_FAMILY_LABELS[profile.source.browserFamily] ?? profile.source.browserFamily}${profile.source.profileName ? ` (${profile.source.profileName})` : ''}`
      : t('auto.components.settings.BrowserProfileRow.796d846483', 'No cookies imported')
  })()

  // Use role=button because nested action buttons make a native button invalid and trigger hydration warnings.
  // Below a 400px column the name line takes the full row and the actions move under it, so the import action
  // can't run over the Active badge or past the row's border.
  return (
    <>
      <div
        role="button"
        tabIndex={0}
        onClick={onSelect}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) {
            return
          }
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onSelect()
          }
        }}
        className={`flex w-full items-center gap-3 rounded-md border px-3 py-2.5 text-left transition-colors cursor-pointer [[data-parent-narrow]_&]:flex-wrap [[data-parent-narrow]_&]:gap-y-1.5 ${
          isActive
            ? 'border-foreground/20 bg-accent/15'
            : 'border-border/70 hover:border-border hover:bg-accent/8'
        }`}
      >
        <div className="min-w-0 flex-1 [[data-parent-narrow]_&]:basis-full">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">
              {translateBrowserSessionProfileLabel(profile.label, profile.id)}
            </span>
            {isActive ? (
              <span className="shrink-0 rounded border border-border/50 px-1.5 text-3xs font-medium leading-4 text-foreground/80">
                {t('auto.components.settings.BrowserProfileRow.c29648fe5b', 'Active')}
              </span>
            ) : null}
          </div>
          <p className="truncate text-2xs text-muted-foreground">{sourceLabel}</p>
        </div>
        <div
          className="flex shrink-0 items-center gap-1 [[data-parent-narrow]_&]:min-w-0 [[data-parent-narrow]_&]:max-w-full [[data-parent-narrow]_&]:shrink [[data-parent-narrow]_&]:*:min-w-0"
          onClick={(e) => e.stopPropagation()}
        >
          {refreshSource ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="xs"
              disabled={isImporting || isRefreshing || clearingCookies}
              onClick={() => handleRefresh(false)}
            >
              {isRefreshing ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <RefreshCw className="size-3" />
              )}
              {t('browser.cookieRefresh.actionShort', 'Refresh')}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost-muted"
            size="xs"
            disabled={isImporting || isRefreshing || clearingCookies}
            onClick={() => setImportOpen(true)}
          >
            {isImporting ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <Import className="size-3" />
            )}
            <span className="group-data-[compact]/settings-shell:min-w-0 group-data-[compact]/settings-shell:truncate">
              {t('browser.import.actionShort', 'Import')}
            </span>
          </Button>
          {/* An SSH host shows this computer's profiles; removing one there would delete it everywhere. */}
          {profile.scope === 'default' || sshRoute ? null : (
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground hover:text-destructive"
              aria-label={t(
                'auto.components.settings.BrowserProfileRow.removeProfile',
                'Remove profile'
              )}
              onClick={async () => {
                const ok = await useAppStore.getState().deleteBrowserSessionProfile(profile.id)
                if (ok) {
                  toast.success(
                    t(
                      'auto.components.settings.BrowserProfileRow.8e636cae25',
                      'Profile "{{value0}}" removed.',
                      { value0: translateBrowserSessionProfileLabel(profile.label, profile.id) }
                    )
                  )
                } else {
                  toast.error(
                    t(
                      'auto.components.settings.BrowserProfileRow.removeFailed',
                      'Could not remove profile "{{value0}}".',
                      { value0: translateBrowserSessionProfileLabel(profile.label, profile.id) }
                    )
                  )
                }
              }}
            >
              <Trash2 className="size-3" />
            </Button>
          )}
        </div>
      </div>
      <BrowserDataImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        profileId={profile.id}
        destinationRoute={destinationRoute}
      />
    </>
  )
}
