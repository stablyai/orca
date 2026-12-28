import { AlertCircle, CheckCircle2, Cookie, History, KeyRound, Puzzle, XCircle } from 'lucide-react'
import type {
  BrowserDataImportCategoryResults,
  BrowserImportCategory,
  BrowserImportCategoryStatus
} from '../../../../../shared/browser/import/browser-data-import-types'
import { useTranslate } from '@/i18n/use-translate'
import { BROWSER_IMPORT_CATEGORY_ORDER } from '@/lib/browser/cookies/browser-data-import-model'

type BrowserDataImportResultsCardProps = {
  results: BrowserDataImportCategoryResults
  historyMergedCount: number | null
}

function StatusIcon({
  status,
  t
}: {
  status: BrowserImportCategoryStatus
  t: ReturnType<typeof useTranslate>
}): React.JSX.Element {
  if (status === 'success') {
    return (
      <span className="inline-flex shrink-0 items-center">
        <CheckCircle2 aria-hidden="true" className="size-4 text-status-success" />
        <span className="sr-only">{t('browser.import.status.success', 'Imported')}</span>
      </span>
    )
  }
  if (status === 'warning') {
    return (
      <span className="inline-flex shrink-0 items-center">
        <AlertCircle aria-hidden="true" className="size-4 text-status-warning" />
        <span className="sr-only">
          {t('browser.import.status.warning', 'Imported with warnings')}
        </span>
      </span>
    )
  }
  return (
    <span className="inline-flex shrink-0 items-center">
      <XCircle aria-hidden="true" className="size-4 text-destructive" />
      <span className="sr-only">{t('browser.import.status.error', 'Failed')}</span>
    </span>
  )
}

export function BrowserDataImportCategoryIcon({
  category
}: {
  category: BrowserImportCategory
}): React.JSX.Element {
  const className = 'size-4 shrink-0 text-muted-foreground'
  switch (category) {
    case 'passwords':
      return <KeyRound className={className} />
    case 'cookies':
      return <Cookie className={className} />
    case 'history':
      return <History className={className} />
    case 'extensions':
      return <Puzzle className={className} />
  }
}

export function browserImportCategoryLabel(
  category: BrowserImportCategory,
  t: ReturnType<typeof useTranslate>
): string {
  switch (category) {
    case 'passwords':
      return t('browser.import.category.passwords', 'Saved passwords')
    case 'cookies':
      return t('browser.import.category.cookies', 'Cookies')
    case 'history':
      return t('browser.import.category.history', 'Browsing history')
    case 'extensions':
      return t('browser.import.category.extensions', 'Extensions')
  }
}

export function BrowserDataImportResultsCard({
  results,
  historyMergedCount
}: BrowserDataImportResultsCardProps): React.JSX.Element {
  const t = useTranslate()

  const labelFor = (category: BrowserImportCategory): string =>
    browserImportCategoryLabel(category, t)

  const rows = BROWSER_IMPORT_CATEGORY_ORDER.filter((category) => results[category] !== undefined)

  return (
    <div className="max-h-80 overflow-y-auto rounded-xl border border-border/80 bg-card/60 divide-y divide-border/60 scrollbar-sleek">
      {rows.map((category) => {
        if (category === 'passwords' && results.passwords) {
          const r = results.passwords
          const summary =
            r.status === 'error'
              ? null
              : t('browser.import.result.passwordsCount', '{{count}} passwords added', {
                  count: r.imported,
                  defaultValue_one: '{{count}} password added'
                })
          return (
            <div key={category} className="space-y-1.5 px-3.5 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 text-sm font-medium text-foreground">
                  <BrowserDataImportCategoryIcon category={category} />
                  <span>{labelFor(category)}</span>
                </div>
                <StatusIcon status={r.status} t={t} />
              </div>
              {r.error ? <p className="text-xs text-destructive wrap-anywhere">{r.error}</p> : null}
              {r.warning ? <p className="text-xs text-status-warning-text">{r.warning}</p> : null}
              {summary && !r.error ? (
                <p className="text-xs text-muted-foreground">{summary}</p>
              ) : null}
            </div>
          )
        }

        if (category === 'cookies' && results.cookies) {
          const r = results.cookies
          const summary =
            r.status === 'error'
              ? null
              : t('browser.import.result.cookiesCount', '{{count}} cookies imported', {
                  count: r.importedCookies,
                  defaultValue_one: '{{count}} cookie imported'
                })
          return (
            <div key={category} className="space-y-1.5 px-3.5 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 text-sm font-medium text-foreground">
                  <BrowserDataImportCategoryIcon category={category} />
                  <span>{labelFor(category)}</span>
                </div>
                <StatusIcon status={r.status} t={t} />
              </div>
              {r.error ? <p className="text-xs text-destructive wrap-anywhere">{r.error}</p> : null}
              {r.warning ? <p className="text-xs text-status-warning-text">{r.warning}</p> : null}
              {summary && !r.error ? (
                <p className="text-xs text-muted-foreground">{summary}</p>
              ) : null}
            </div>
          )
        }

        if (category === 'history' && results.history) {
          const r = results.history
          const count = historyMergedCount ?? r.importedCount
          return (
            <div key={category} className="space-y-1.5 px-3.5 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 text-sm font-medium text-foreground">
                  <BrowserDataImportCategoryIcon category={category} />
                  <span>{labelFor(category)}</span>
                </div>
                <StatusIcon status={r.status} t={t} />
              </div>
              {r.error ? <p className="text-xs text-destructive wrap-anywhere">{r.error}</p> : null}
              {!r.error ? (
                <p className="text-xs text-muted-foreground">
                  {t('browser.import.result.historyCount', '{{count}} pages imported', {
                    count,
                    defaultValue_one: '{{count}} page imported'
                  })}
                </p>
              ) : null}
            </div>
          )
        }

        if (category === 'extensions' && results.extensions) {
          const r = results.extensions
          const addedCount = r.installedCount
          return (
            <div key={category} className="space-y-2 px-3.5 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 text-sm font-medium text-foreground">
                  <BrowserDataImportCategoryIcon category={category} />
                  <span>{labelFor(category)}</span>
                </div>
                <StatusIcon status={r.status} t={t} />
              </div>
              {r.error ? <p className="text-xs text-destructive wrap-anywhere">{r.error}</p> : null}
              {addedCount > 0 || r.alreadyInstalledCount > 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t('browser.import.result.extensionsCount', '{{count}} installed', {
                    count: addedCount
                  })}
                  {r.alreadyInstalledCount > 0
                    ? ` · ${t('browser.import.result.extensionsAlready', '{{count}} already installed', { count: r.alreadyInstalledCount })}`
                    : ''}
                </p>
              ) : null}
              {r.skippedItems.length > 0 ? (
                <div className="space-y-2 pt-0.5">
                  {r.skippedItems.map((item) => (
                    <div key={item.id} className="space-y-0.5">
                      <p className="truncate text-xs font-medium text-foreground">{item.name}</p>
                      <p className="text-xs text-status-warning-text wrap-anywhere">
                        {item.reason}
                      </p>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          )
        }

        return null
      })}
    </div>
  )
}
