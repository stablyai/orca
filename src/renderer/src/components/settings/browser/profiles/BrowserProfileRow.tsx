import { useEffect, useRef, useState } from 'react'
import { Import, Loader2, RefreshCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  useConfirmationDialog,
  type ConfirmationDialogContextValue
} from '@/lib/confirmation/confirmation-dialog-context'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  BrowserCookieImportSummary,
  BrowserSessionProfile
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { Button } from '../../../ui/button'
import type { BrowserSshPageCookieImportRoute } from '@/store/slices/browser/browser-slice-contract'
import { useAppStore } from '../../../../store/index'
import { BROWSER_FAMILY_LABELS } from '../../../../../../shared/browser/browser-family-labels'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { formatCookieRefreshSourceLabel } from '@/lib/browser/cookies/browser-cookie-refresh'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { useBrowserCookieRefresh } from '../../../browser-pane/assemble-chrome/profile-routing/use-browser-cookie-refresh'
import { BrowserDataImportDialog } from '../../../browser-pane/import/BrowserDataImportDialog'
import type {
  BrowserImportDestinationRoute,
  DetectedImportBrowser
} from '@/lib/browser/cookies/browser-data-import-model'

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

async function confirmAndDeleteBrowserSessionProfile({
  profile,
  targetHostId,
  confirm,
  signal,
  t
}: {
  profile: BrowserSessionProfile
  targetHostId: ExecutionHostId
  confirm: ConfirmationDialogContextValue
  signal: AbortSignal
  t: Translate
}): Promise<void> {
  const profileLabel = translateBrowserSessionProfileLabel(profile.label, profile.id, t)
  if (targetHostId === LOCAL_EXECUTION_HOST_ID) {
    const affectedWebsites = (useAppStore.getState().settings?.pinnedWebsites ?? []).filter(
      (site) => site.profileId === profile.id
    )
    if (affectedWebsites.length > 0) {
      const websites = affectedWebsites.map((site) => site.name).join(', ')
      const confirmed = await confirm({
        title: t('browser.profileDelete.pinnedWebsitesTitle', 'Remove profile "{{profile}}"?', {
          profile: profileLabel
        }),
        description:
          affectedWebsites.length === 1
            ? t(
                'browser.profileDelete.pinnedWebsitesDescriptionOne',
                'Pinned website {{websites}} uses this profile. After removing it, open Edit website… to choose another profile.',
                { websites }
              )
            : t(
                'browser.profileDelete.pinnedWebsitesDescriptionMany',
                'Pinned websites ({{websites}}) use this profile. After removing it, open Edit website… on each one to choose another profile.',
                { websites }
              ),
        confirmLabel: t(
          'auto.components.settings.BrowserProfileRow.removeProfile',
          'Remove profile'
        ),
        confirmVariant: 'destructive',
        signal
      })
      if (!confirmed || signal.aborted) {
        return
      }
    }
  }
  const ok = await useAppStore.getState().deleteBrowserSessionProfile(profile.id, targetHostId)
  if (ok) {
    toast.success(
      t('auto.components.settings.BrowserProfileRow.8e636cae25', 'Profile "{{value0}}" removed.', {
        value0: profileLabel
      })
    )
  } else {
    toast.error(
      t(
        'auto.components.settings.BrowserProfileRow.removeFailed',
        'Could not remove profile "{{value0}}".',
        { value0: profileLabel }
      )
    )
  }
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
  const confirm = useConfirmationDialog()
  const [importOpen, setImportOpen] = useState(false)
  const [removing, setRemoving] = useState(false)
  const removingRef = useRef(false)
  const confirmAbortRef = useRef<AbortController | null>(null)
  const targetHostId: ExecutionHostId =
    destinationRoute?.kind === 'remote-runtime'
      ? toRuntimeExecutionHostId(destinationRoute.environmentId)
      : LOCAL_EXECUTION_HOST_ID
  useEffect(() => {
    const controller = new AbortController()
    confirmAbortRef.current = controller
    return () => {
      controller.abort()
      if (confirmAbortRef.current === controller) {
        confirmAbortRef.current = null
      }
    }
  }, [profile.id, targetHostId])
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
          : formatUiRelativeTime(diffMs, undefined, refreshLoadedAt)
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
  return (
    <>
      <div
        role="button"
        aria-pressed={isActive}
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
        className={`flex w-full flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border px-3 py-2.5 text-left transition-colors cursor-pointer ${
          isActive
            ? 'border-foreground/20 bg-accent/15'
            : 'border-border/70 hover:border-border hover:bg-accent/8'
        }`}
      >
        <div className="min-w-0 grow basis-44">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium wrap-anywhere">
              {translateBrowserSessionProfileLabel(profile.label, profile.id, t)}
            </span>
            {isActive ? (
              <span className="shrink-0 rounded border border-border/50 px-1.5 text-3xs font-medium leading-4 text-foreground/80">
                {t('auto.components.settings.BrowserProfileRow.c29648fe5b', 'Active')}
              </span>
            ) : null}
          </div>
          <p className="wrap-anywhere text-2xs text-muted-foreground">{sourceLabel}</p>
        </div>
        <div
          className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1"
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
            {t('browser.import.actionShort', 'Import')}
          </Button>
          {/* An SSH host shows this computer's profiles; removing one there would delete it everywhere. */}
          {profile.scope === 'default' || sshRoute ? null : (
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground hover:text-destructive"
              disabled={removing}
              aria-label={t(
                'auto.components.settings.BrowserProfileRow.removeProfile',
                'Remove profile'
              )}
              onClick={() => {
                if (removingRef.current) {
                  return
                }
                const controller = confirmAbortRef.current
                if (!controller || controller.signal.aborted) {
                  return
                }
                removingRef.current = true
                setRemoving(true)
                void confirmAndDeleteBrowserSessionProfile({
                  profile,
                  targetHostId,
                  confirm,
                  signal: controller.signal,
                  t
                }).finally(() => {
                  removingRef.current = false
                  if (!controller.signal.aborted) {
                    setRemoving(false)
                  }
                })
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
