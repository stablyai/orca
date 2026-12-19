import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { BrowserCookieImportExecutionResult } from '@/store/slices/browser/browser-slice-contract'
import type { BrowserCookieRefreshSource } from '../../../../../shared/browser/cookies/browser-cookie-refresh'
import { browserCookieImportFailureText } from './browser-cookie-import-error-copy'
import { browserCookieImportSummaryNotes } from './browser-cookie-import-toast'
import { formatCookieRefreshSourceLabel } from './browser-cookie-refresh'

const MAX_LISTED_KEPT_SITES = 5
const MISSING_SOURCE_CODES = new Set(['browserNotFound', 'browserProfileDatabaseMissing'])

const formatKeptSiteList = (sites: readonly string[]): string =>
  sites.length <= MAX_LISTED_KEPT_SITES
    ? sites.join(', ')
    : translate('browser.cookieRefresh.toast.moreSites', '{{sites}} +{{count}} more', {
        sites: sites.slice(0, MAX_LISTED_KEPT_SITES).join(', '),
        count: sites.length - MAX_LISTED_KEPT_SITES
      })

const noteOptions = (notes: readonly (string | null)[]) => {
  const description = notes.filter((n): n is string => n !== null).join('\n')
  return description ? { description, classNames: { description: 'whitespace-pre-line' } } : {}
}

export function emitBrowserCookieRefreshToast({
  result,
  source,
  onIncludeChanged,
  onChooseSource
}: {
  result: BrowserCookieImportExecutionResult
  source: Pick<BrowserCookieRefreshSource, 'browserFamily' | 'profileName'>
  onIncludeChanged?: () => void
  onChooseSource?: () => void
}): void {
  const sourceLabel = formatCookieRefreshSourceLabel(source)
  if (!result.ok) {
    if (result.reason === 'canceled') {
      return
    }
    if (result.reasonCode && MISSING_SOURCE_CODES.has(result.reasonCode)) {
      toast.error(
        translate('browser.cookieRefresh.toast.sourceMissingTitle', "{{source}} wasn't found", {
          source: sourceLabel
        }),
        {
          description: translate(
            'browser.cookieRefresh.toast.sourceMissingDescription',
            'Choose where to refresh from.'
          ),
          action: onChooseSource
            ? {
                label: translate('browser.cookieRefresh.toast.chooseSource', 'Choose source…'),
                onClick: onChooseSource
              }
            : undefined,
          duration: 10_000
        }
      )
    } else {
      toast.error(browserCookieImportFailureText(result))
    }
    return
  }

  const refreshedSites = result.summary.refresh?.refreshedSites ?? []
  const keptChangedSites = result.summary.refresh?.keptChangedSites ?? []
  const { warningNote, partitionNote, googleNote, locationNote } = browserCookieImportSummaryNotes(
    result.summary,
    result
  )
  const keptNote =
    keptChangedSites.length > 0
      ? translate(
          'browser.cookieRefresh.toast.keptChanged',
          'Kept {{count}} sites that changed in Quibo: {{sites}}',
          {
            count: keptChangedSites.length,
            sites: formatKeptSiteList(keptChangedSites),
            defaultValue_one: 'Kept {{count}} site that changed in Quibo: {{sites}}'
          }
        )
      : null
  const action =
    keptChangedSites.length > 0 && onIncludeChanged
      ? {
          label: translate('browser.cookieRefresh.toast.refreshTheseToo', 'Refresh these too'),
          onClick: onIncludeChanged
        }
      : undefined
  const degraded = Boolean(result.summary.warning || partitionNote)
  const extraNotes = [locationNote, warningNote, partitionNote, googleNote]
  if (refreshedSites.length > 0) {
    const notes = [keptNote, ...extraNotes]
    ;(degraded ? toast.warning : toast.success)(
      translate(
        'browser.cookieRefresh.toast.refreshed',
        'Refreshed {{count}} sites from {{source}}',
        {
          count: refreshedSites.length,
          source: sourceLabel,
          defaultValue_one: 'Refreshed {{count}} site from {{source}}'
        }
      ),
      { ...noteOptions(notes), action, duration: notes.some(Boolean) ? 12_000 : undefined }
    )
  } else if (keptNote) {
    ;(degraded ? toast.warning : toast.info)(keptNote, {
      ...noteOptions(extraNotes),
      action,
      duration: 12_000
    })
  } else if (warningNote || partitionNote) {
    const rest = warningNote
      ? [locationNote, partitionNote, googleNote]
      : [locationNote, googleNote]
    toast.warning(warningNote ?? partitionNote ?? '', { ...noteOptions(rest), duration: 12_000 })
  } else {
    toast.success(translate('browser.cookieRefresh.toast.upToDate', 'Already up to date'), {
      ...noteOptions([locationNote, googleNote]),
      duration: locationNote || googleNote ? 12_000 : undefined
    })
  }
}
