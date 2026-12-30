import { useState } from 'react'
import { ChevronRight, Loader2 } from 'lucide-react'
import { Collapse } from '@/components/ui/collapse'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import type {
  BrowserDataImportSelection,
  BrowserImportCategory
} from '../../../../../shared/browser/import/browser-data-import-types'
import {
  BrowserDataImportCategoryIcon,
  browserImportCategoryLabel
} from './BrowserDataImportResultsCard'
import { BROWSER_IMPORT_CATEGORY_ORDER } from '@/lib/browser/cookies/browser-data-import-model'

function ExtensionRestriction() {
  const t = useTranslate()
  const blockedByTeam = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.browserExtensions)
  return blockedByTeam
    ? t(
        'settings.browser.extensions.teamDisabled',
        'Browser extensions are turned off by your team.'
      )
    : t('browser.import.extensions.turnedOff', 'Browser extensions are turned off in Settings.')
}

type BrowserDataImportCategoryListProps = {
  idPrefix: string
  hasSource: boolean
  supportsChromium: boolean
  available: BrowserDataImportSelection
  cookiesOnlyRemote: boolean
  cookiesHostLabel: string | null
  importing: boolean
  effectiveSelection: BrowserDataImportSelection
  activeCategories: BrowserDataImportSelection
  onToggle: (category: BrowserImportCategory, checked: boolean) => void
  /** Opened under the Cookies row by its summary button while cookies are selected. */
  cookiesDetail?: React.ReactNode
  cookiesSummary?: string
}

export function BrowserDataImportCategoryList({
  idPrefix,
  hasSource,
  supportsChromium,
  available,
  cookiesOnlyRemote,
  cookiesHostLabel,
  importing,
  effectiveSelection,
  activeCategories,
  onToggle,
  cookiesDetail,
  cookiesSummary
}: BrowserDataImportCategoryListProps): React.JSX.Element {
  const t = useTranslate()
  const [cookiesDetailOpen, setCookiesDetailOpen] = useState(false)
  const hasCookiesDetail = Boolean(cookiesDetail && effectiveSelection.cookies)
  if (cookiesDetailOpen && !hasCookiesDetail) {
    setCookiesDetailOpen(false)
  }
  const cookiesDetailId = `${idPrefix}-cookies-detail`

  return (
    <div className="rounded-xl border border-border/80 bg-card/60 divide-y divide-border/60">
      {BROWSER_IMPORT_CATEGORY_ORDER.map((category) => {
        const chromiumOnly = category === 'passwords' || category === 'extensions'
        const blockedByRemote = cookiesOnlyRemote && category !== 'cookies'
        const blockedByBrowser = Boolean(
          !blockedByRemote && hasSource && chromiumOnly && !supportsChromium
        )
        const disabled = importing || !hasSource || !available[category]
        const checked = effectiveSelection[category]
        const switchId = `${idPrefix}-${category}`
        const isRunningRow = importing && activeCategories[category]
        const showCookiesSummary = category === 'cookies' && hasCookiesDetail && cookiesSummary

        const rowContent = (
          <>
            <div className="flex min-w-0 items-center gap-2.5">
              <BrowserDataImportCategoryIcon category={category} />
              <div className="min-w-0">
                <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
                  <span id={`${switchId}-name`} className="shrink-0">
                    {browserImportCategoryLabel(category, t)}
                  </span>
                  {showCookiesSummary ? (
                    <button
                      type="button"
                      aria-expanded={cookiesDetailOpen}
                      aria-controls={cookiesDetailId}
                      onClick={() => setCookiesDetailOpen((open) => !open)}
                      className="group/sites inline-flex min-w-0 cursor-pointer items-center gap-0.5 rounded-sm text-xs font-normal text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="truncate">{cookiesSummary}</span>
                      <ChevronRight
                        aria-hidden
                        className="size-3 shrink-0 transition-transform group-aria-expanded/sites:rotate-90 motion-reduce:transition-none"
                      />
                    </button>
                  ) : null}
                </span>
                {blockedByRemote ? (
                  <span className="block text-2xs text-muted-foreground">
                    {t('browser.import.localProfilesOnly', 'Local profiles only')}
                  </span>
                ) : blockedByBrowser ? (
                  <span className="block text-2xs text-muted-foreground">
                    {t('browser.import.chromiumOnly', 'Chromium browsers only')}
                  </span>
                ) : hasSource && !available[category] && category !== 'history' ? (
                  <span className="block text-2xs text-muted-foreground">
                    {category === 'extensions' ? (
                      <ExtensionRestriction />
                    ) : category === 'passwords' ? (
                      t(
                        'settings.browser.passwords.importBlockedByTeam',
                        'Password import is turned off by your team.'
                      )
                    ) : (
                      t(
                        'browser.cookieImport.errors.blockedByTeamPolicy',
                        'Cookie import is turned off by your team.'
                      )
                    )}
                  </span>
                ) : category === 'cookies' && cookiesHostLabel ? (
                  <span
                    id={`${switchId}-host`}
                    className="block truncate text-2xs text-muted-foreground"
                  >
                    {t('browser.import.cookiesHost', 'Imports into {{host}}', {
                      host: cookiesHostLabel
                    })}
                  </span>
                ) : null}
              </div>
            </div>
            {isRunningRow ? (
              <span className="inline-flex shrink-0 items-center">
                <Loader2
                  aria-hidden="true"
                  className="size-4 animate-spin text-muted-foreground motion-reduce:animate-none"
                />
                <span className="sr-only">{t('browser.import.importing', 'Importing…')}</span>
              </span>
            ) : (
              <Switch
                id={switchId}
                checked={checked}
                disabled={disabled}
                // Keeps the summary button's text out of the switch's name.
                aria-labelledby={
                  showCookiesSummary ? `${switchId}-name ${switchId}-host` : undefined
                }
                onCheckedChange={(next) => onToggle(category, next)}
              />
            )}
          </>
        )

        const row = isRunningRow ? (
          <div className="flex items-center justify-between gap-3 px-3.5 py-3 opacity-80">
            {rowContent}
          </div>
        ) : (
          <label
            htmlFor={switchId}
            className={cn(
              'flex items-center justify-between gap-3 px-3.5 py-3 transition-colors',
              disabled ? 'cursor-default opacity-60' : 'cursor-pointer hover:bg-accent/40'
            )}
          >
            {rowContent}
          </label>
        )
        return (
          <div key={category}>
            {row}
            {category === 'cookies' && hasCookiesDetail ? (
              <Collapse id={cookiesDetailId} open={cookiesDetailOpen} keepMounted>
                {cookiesDetail}
              </Collapse>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
