import { Check, CircleAlert } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { describeSkippedBrowserPasswords } from '@/lib/browser/browser-password-import-summary'
import { cn } from '@/lib/class-names'
import { BROWSER_IMPORT_CATEGORY_ORDER } from '@/lib/browser/cookies/browser-data-import-model'
import { browserSourceOnHost } from '@/lib/browser/cookies/browser-profile-source-label'
import type {
  BrowserImportCategoryStatus,
  BrowserImportCategory
} from '#shared/browser/import/browser-data-import-types'
import { categoryDescription, categoryLabel } from './BrowserDataImportCategoryList'
import type { ImportProgress } from './use-browser-data-import'
import type { RunBrowserDataImportResult } from './browser-data-import-runner'
import { ExportNote } from './BrowserDataImportFiles'

type ResultProps = RunBrowserDataImportResult & {
  progress?: ImportProgress
  onRetry?: (category: BrowserImportCategory) => void
  remoteHostLabel?: string | null
  cookiesFromHost?: boolean
}

function statusLabel(status: BrowserImportCategoryStatus | 'running', t: Translate): string {
  switch (status) {
    case 'running':
      return t('browser.import.importing', 'Importing…')
    case 'success':
      return t('browser.import.status.success', 'Imported')
    case 'warning':
      return t('browser.import.status.warning', 'Imported with warnings')
    case 'error':
      return t('browser.import.status.error', 'Failed')
  }
}

function resultCount(
  category: BrowserImportCategory,
  { results, historyMergedCount }: ResultProps,
  t: Translate
): string | undefined {
  if (category === 'passwords' && results.passwords) {
    return t('browser.import.result.added', '{{count, number}} added', {
      count: results.passwords.imported,
      defaultValue_one: '{{count, number}} added'
    })
  }
  if (category === 'cookies' && results.cookies) {
    const sites = results.cookies.siteCount
    return sites
      ? t('browser.import.result.sitesAdded', '{{count, number}} sites added', {
          count: sites,
          defaultValue_one: '{{count, number}} site added'
        })
      : t('browser.import.result.cookiesCount', '{{count}} cookies imported', {
          count: results.cookies.importedCookies,
          defaultValue_one: '{{count}} cookie imported'
        })
  }
  if (category === 'history' && results.history) {
    const count = historyMergedCount ?? results.history.importedCount
    if (results.history.includesUpdates) {
      return t('browser.import.result.historyCount', '{{count}} pages imported', {
        count,
        defaultValue_one: '{{count}} page imported'
      })
    }
    return t('browser.import.result.pagesAdded', '{{count, number}} pages added', {
      count,
      defaultValue_one: '{{count, number}} page added'
    })
  }
  if (category === 'extensions' && results.extensions) {
    const { installedCount, alreadyInstalledCount } = results.extensions
    return [
      t('browser.import.result.extensionsCount', '{{count}} installed', { count: installedCount }),
      alreadyInstalledCount
        ? t('browser.import.result.extensionsAlready', '{{count}} already installed', {
            count: alreadyInstalledCount
          })
        : null
    ]
      .filter(Boolean)
      .join(' · ')
  }
  return undefined
}

export function importResultTitle(
  progress: ImportProgress,
  remoteHostLabel: string | null,
  t: Translate
): string {
  if (progress.active) {
    const { browserLabel, machine } = progress.run.source
    return t('browser.import.running', 'Importing from {{browser}}', {
      browser: browserSourceOnHost(browserLabel, machine === 'remote', remoteHostLabel, t)
    })
  }
  if (progress.stopped) {
    return t('browser.import.stopped', 'Import stopped')
  }
  const failed = BROWSER_IMPORT_CATEGORY_ORDER.filter(
    (category) => progress.errors[category] || progress.results[category]?.status === 'error'
  )
  if (failed.length === 1) {
    switch (failed[0]) {
      case 'cookies':
        return t('browser.import.result.cookiesFailed', 'Cookies weren’t imported')
      case 'passwords':
        return t('browser.import.result.passwordsFailed', 'Passwords weren’t imported')
      case 'history':
        return t('browser.import.result.historyFailed', 'History wasn’t imported')
      case 'extensions':
        return t('browser.import.result.extensionsFailed', 'Extensions weren’t installed')
    }
  }
  return failed.length
    ? t('browser.import.result.partial', 'Some items weren’t imported')
    : t('browser.import.completeTitle', 'Import finished')
}

function categoryState(category: BrowserImportCategory, props: ResultProps, t: Translate) {
  const { results, progress, remoteHostLabel, cookiesFromHost } = props
  const result = results[category]
  const file =
    category === 'passwords' || category === 'cookies' ? progress?.run.files[category] : undefined
  const running = progress?.active?.[category]
  const failed = !running && Boolean(progress?.errors[category] || result?.status === 'error')
  const error = progress?.errors[category]?.message ?? result?.error
  const waiting = !result && !failed && !running
  const skipped = waiting && (!progress?.active || progress.stopped || progress.retrying)
  const detail = categoryDescription(category, t, file, remoteHostLabel, true, cookiesFromHost)
  const warning = result && 'warning' in result ? result.warning : undefined
  const skippedPasswords =
    category === 'passwords' && results.passwords
      ? describeSkippedBrowserPasswords(results.passwords, !warning && !error)
      : undefined
  const count = skipped
    ? t('browser.import.result.notImported', 'Not imported')
    : resultCount(category, props, t)
  return { running, failed, error, waiting, detail, warning, skippedPasswords, count }
}

export function BrowserDataImportResultsCard(props: ResultProps) {
  const { results, progress, onRetry } = props
  const t = useTranslate()
  const busy = Boolean(progress?.active)
  return (
    <>
      <ul aria-live="polite">
        {BROWSER_IMPORT_CATEGORY_ORDER.map((category) => {
          const result = results[category]
          if (!result && !progress?.run.categories[category]) {
            return null
          }
          const { running, failed, error, waiting, detail, warning, skippedPasswords, count } =
            categoryState(category, props, t)
          const label = categoryLabel(category, t)
          const status = running ? 'running' : failed ? 'error' : result?.status
          return (
            <li key={category} data-import-row="" className="flex items-start gap-3 px-2 py-2.5">
              <span
                aria-hidden
                className="grid h-5 w-4 shrink-0 place-items-center text-muted-foreground"
              >
                {running ? (
                  <LoadingSpinner className="size-4" />
                ) : waiting ? (
                  <span aria-hidden className="size-1.5 rounded-full bg-muted-foreground/45" />
                ) : failed || result?.status === 'warning' ? (
                  <CircleAlert
                    className={cn('size-4', failed ? 'text-destructive' : 'text-status-warning')}
                  />
                ) : (
                  <Check className="size-4 text-status-success" />
                )}
              </span>
              <div className="min-w-0 flex-1 wrap-anywhere">
                <p className={cn('font-medium', waiting && 'text-muted-foreground')}>{label}</p>
                {status && (!failed || error) && (
                  <span className="sr-only">{statusLabel(status, t)}</span>
                )}
                {failed ? (
                  <p className="text-xs leading-4.25 text-destructive">
                    {error || t('browser.import.status.error', 'Failed')}
                  </p>
                ) : (
                  detail && <p className="text-xs leading-4.25 text-muted-foreground">{detail}</p>
                )}
                {!running && skippedPasswords && (
                  <p className="text-xs text-muted-foreground">{skippedPasswords}</p>
                )}
                {!running && warning && (
                  <p className="text-xs text-status-warning-text">{warning}</p>
                )}
                {!running &&
                  category === 'extensions' &&
                  results.extensions?.skippedItems.map((item) => (
                    <p key={item.id} className="mt-1 text-xs text-status-warning-text">
                      <span className="font-medium">{item.name}</span> · {item.reason}
                    </p>
                  ))}
              </div>
              {failed && onRetry && !progress?.errors[category]?.expired ? (
                <Button
                  type="button"
                  variant="outline"
                  size="toolbar"
                  className="-mt-1"
                  data-import-focus
                  disabled={busy}
                  onClick={() => onRetry(category)}
                  aria-label={t('browser.import.result.retryLabel', 'Try again · {{category}}', {
                    category: label
                  })}
                >
                  {t('browser.import.result.again', 'Try again')}
                </Button>
              ) : (
                !running &&
                !failed &&
                count && (
                  <span className="max-w-[45%] text-right text-[13px] text-muted-foreground tabular-nums wrap-anywhere">
                    {count}
                  </span>
                )
              )}
            </li>
          )
        })}
      </ul>
      {!busy &&
        Object.values(progress?.run.files ?? {}).map((file) =>
          results[file.kind] && results[file.kind]?.status !== 'error' ? (
            <ExportNote file={file} key={file.id} done />
          ) : null
        )}
    </>
  )
}
