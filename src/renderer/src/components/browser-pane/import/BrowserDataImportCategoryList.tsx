import { Loader2 } from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  BrowserDataImportSelection,
  BrowserImportCategory
} from '../../../../../shared/browser/import/browser-data-import-types'
import {
  BrowserDataImportCategoryIcon,
  browserImportCategoryLabel
} from './BrowserDataImportResultsCard'
import { BROWSER_IMPORT_CATEGORY_ORDER } from './browser-data-import-model'

type BrowserDataImportCategoryListProps = {
  idPrefix: string
  hasSource: boolean
  supportsChromium: boolean
  cookiesOnlyRemote: boolean
  cookiesHostLabel: string | null
  importing: boolean
  effectiveSelection: BrowserDataImportSelection
  activeCategories: BrowserDataImportSelection
  onToggle: (category: BrowserImportCategory, checked: boolean) => void
  /** Shown under the Cookies row while cookies are selected. */
  cookiesDetail?: React.ReactNode
}

export function BrowserDataImportCategoryList({
  idPrefix,
  hasSource,
  supportsChromium,
  cookiesOnlyRemote,
  cookiesHostLabel,
  importing,
  effectiveSelection,
  activeCategories,
  onToggle,
  cookiesDetail
}: BrowserDataImportCategoryListProps): React.JSX.Element {
  const t = useTranslate()

  return (
    <div className="space-y-0.5 rounded-xl border border-border/80 bg-card/60 p-1">
      {BROWSER_IMPORT_CATEGORY_ORDER.map((category) => {
        const chromiumOnly = category === 'passwords' || category === 'extensions'
        const blockedByRemote = cookiesOnlyRemote && category !== 'cookies'
        const blockedByBrowser = Boolean(
          !blockedByRemote && hasSource && chromiumOnly && !supportsChromium
        )
        const disabled = importing || !hasSource || blockedByRemote || blockedByBrowser
        const checked = effectiveSelection[category]
        const switchId = `${idPrefix}-${category}`
        const isRunningRow = importing && activeCategories[category]

        const rowContent = (
          <>
            <div className="flex min-w-0 items-center gap-2.5">
              <BrowserDataImportCategoryIcon category={category} />
              <div className="min-w-0">
                <span className="block text-sm font-medium text-foreground">
                  {browserImportCategoryLabel(category, t)}
                </span>
                {blockedByRemote ? (
                  <span className="block text-2xs text-muted-foreground">
                    {t('browser.import.localProfilesOnly', 'Not on remote hosts yet')}
                  </span>
                ) : blockedByBrowser ? (
                  <span className="block text-2xs text-muted-foreground">
                    {t('browser.import.chromiumOnly', 'Chromium browsers only')}
                  </span>
                ) : category === 'cookies' && cookiesHostLabel ? (
                  <span className="block truncate text-2xs text-muted-foreground">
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
                onCheckedChange={(next) => onToggle(category, next)}
              />
            )}
          </>
        )

        const row = isRunningRow ? (
          <div className="flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 opacity-80">
            {rowContent}
          </div>
        ) : (
          <label
            htmlFor={switchId}
            className={cn(
              'flex items-center justify-between gap-3 rounded-lg px-2.5 py-2.5 transition-colors',
              disabled ? 'cursor-default opacity-60' : 'cursor-pointer hover:bg-accent/40'
            )}
          >
            {rowContent}
          </label>
        )
        return (
          <div key={category}>
            {row}
            {category === 'cookies' && checked ? cookiesDetail : null}
          </div>
        )
      })}
    </div>
  )
}
