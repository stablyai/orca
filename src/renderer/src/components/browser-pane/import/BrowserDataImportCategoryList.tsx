import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapse } from '@/components/ui/collapse'
import { getIntlLocale } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  BrowserDataImportSelection,
  BrowserImportCategory,
  BrowserImportPreview,
  BrowserImportFile
} from '#shared/browser/import/browser-data-import-types'
import { BrowserCookieImportSitePicker } from './BrowserCookieImportSitePicker'
import { ImportPolicyNotice } from './BrowserImportLayout'
import type { BrowserCookieImportSiteScopeState } from './browser-cookie-import-site-scope'
import {
  BROWSER_IMPORT_CATEGORY_ORDER,
  type BrowserImportRun,
  type BrowserImportSourceOption
} from '@/lib/browser/cookies/browser-data-import-model'
import type { BrowserImportSources } from './use-browser-import-sources'

export function categoryLabel(category: BrowserImportCategory, t: Translate): string {
  switch (category) {
    case 'passwords':
      return t('browser.import.category.passwords', 'Passwords')
    case 'cookies':
      return t('browser.import.category.cookies', 'Cookies')
    case 'history':
      return t('browser.import.category.history', 'History')
    case 'extensions':
      return t('browser.import.category.extensions', 'Extensions')
  }
}

export function categoryDescription(
  category: BrowserImportCategory,
  t: Translate,
  file?: BrowserImportFile,
  host?: string | null,
  complete = false,
  /** They are copied from that host's own browser to this device. */
  cookiesFromHost = false
): string | undefined {
  if (file) {
    return t('browser.import.files.from', 'From {{file}}', { file: file.name })
  }
  switch (category) {
    case 'cookies':
      if (host && cookiesFromHost) {
        return t('browser.import.cookiesFromHost', 'Copies logins from {{host}} to this device', {
          host
        })
      }
      return host
        ? t('browser.import.cookiesHost', 'Imports into {{host}}', { host })
        : t('browser.import.cookieDescription', 'Site sign-ins and preferences')
    case 'history':
      return t('browser.import.historyShared', 'Shared by all your Orca browser profiles')
    case 'extensions':
      return complete
        ? t('browser.import.extensions.fromStore', 'From the Chrome Web Store')
        : t('browser.import.extensions.approval', 'From the Chrome Web Store, with your approval')
    case 'passwords':
      return undefined
  }
}

function countLabel(
  category: BrowserImportCategory,
  preview: BrowserImportPreview,
  t: Translate,
  file?: BrowserImportFile
): string | undefined {
  switch (category) {
    case 'passwords':
      return (file?.count ?? preview.passwordCount)?.toLocaleString(getIntlLocale())
    case 'cookies': {
      const count = file?.count ?? preview.siteCount
      return count === undefined
        ? undefined
        : t('browser.cookieRefresh.rowSiteCount', '{{count}} sites', {
            count,
            defaultValue_one: '{{count}} site'
          })
    }
    case 'history':
      return preview.historyCount === undefined
        ? undefined
        : t('browser.import.folder.pages', '{{count, number}} recent pages', {
            count: preview.historyCount,
            defaultValue_one: '{{count, number}} recent page'
          })
    case 'extensions':
      return preview.extensions
        ? t('browser.import.extensions.available', '{{count}} available', {
            count: preview.extensions.length,
            defaultValue_one: '{{count}} available'
          })
        : undefined
  }
}

type Props = {
  source: BrowserImportSourceOption
  sources: BrowserImportSources
  selection: BrowserDataImportSelection
  available: BrowserDataImportSelection
  cookiesFromHost: boolean
  preview: BrowserImportPreview
  files: BrowserImportRun['files']
  siteScope: BrowserCookieImportSiteScopeState
  disabled: boolean
  chosenIds: string[]
  toggle: (key: BrowserImportCategory, checked: boolean) => void
  toggleExtension: (id: string, checked: boolean) => void
}

export function BrowserDataImportCategoryList({
  source,
  sources,
  selection,
  available,
  cookiesFromHost,
  preview,
  files,
  siteScope,
  disabled,
  chosenIds,
  toggle,
  toggleExtension
}: Props) {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const prefix = useId()
  const { scope, pageSite } = siteScope
  if (sources.blockedByPolicy) {
    return <ImportPolicyNotice />
  }
  const choices =
    selection.extensions && !preview.needsExtensionNames ? (preview.extensions ?? []) : []
  const chosen = new Set(chosenIds)
  const siteLabel =
    scope.mode === 'chosen'
      ? t('browser.cookieRefresh.rowSiteCount', '{{count}} sites', {
          count: scope.sites.length,
          defaultValue_one: '{{count}} site'
        })
      : scope.mode === 'page'
        ? pageSite
        : null
  return (
    <ul>
      {BROWSER_IMPORT_CATEGORY_ORDER.map((category) => {
        if (!available[category]) {
          return null
        }
        const file =
          category === 'passwords' || category === 'cookies' ? files[category] : undefined
        const checked = selection[category]
        const extensions = category === 'extensions'
        const mixed = extensions && checked && chosenIds.length < choices.length
        const showSites = category === 'cookies' && checked && !file
        const id = prefix + category
        const description = categoryDescription(
          category,
          t,
          file,
          sources.remoteHostLabel,
          false,
          cookiesFromHost
        )
        const count = countLabel(category, preview, t, file)
        return (
          <li key={category}>
            <div className="relative flex items-start gap-3 rounded-md px-2 py-2.5 hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50">
              <Checkbox
                id={id}
                strongEdge
                flat
                checked={mixed ? 'indeterminate' : checked}
                aria-describedby={description ? `${id}-description` : undefined}
                className="relative z-1 mt-0.5 shrink-0"
                disabled={disabled}
                onCheckedChange={(next) => {
                  if (category === 'cookies' && !next) {
                    setExpanded(false)
                  }
                  toggle(category, next === true)
                }}
              />
              <div className="min-w-0 flex-1 wrap-anywhere">
                <label
                  htmlFor={id}
                  className="block cursor-pointer font-medium after:absolute after:inset-0"
                >
                  {categoryLabel(category, t)}
                </label>
                {description && (
                  <span
                    id={`${id}-description`}
                    className="block text-xs leading-4.25 text-muted-foreground"
                  >
                    {description}
                  </span>
                )}
              </div>
              {showSites ? (
                <Button
                  type="button"
                  variant="link"
                  size="inlineInherit"
                  aria-expanded={expanded}
                  aria-controls={`${id}-sites`}
                  className="relative max-w-[45%]"
                  disabled={disabled}
                  onClick={() => setExpanded((v) => !v)}
                >
                  <span className="truncate text-[13px] font-normal text-muted-foreground tabular-nums">
                    {siteLabel ?? count ?? t('browser.import.sites.all', 'All sites')}
                  </span>
                </Button>
              ) : (
                count && (
                  <span className="max-w-[45%] text-right text-[13px] text-muted-foreground tabular-nums wrap-anywhere">
                    {count}
                  </span>
                )
              )}
            </div>
            {showSites && (
              <Collapse id={`${id}-sites`} open={expanded} keepMounted>
                <BrowserCookieImportSitePicker
                  siteScope={siteScope}
                  source={source}
                  environmentId={source.machine === 'remote' ? sources.environmentId : null}
                  disabled={disabled}
                />
              </Collapse>
            )}
            {extensions && (
              <Collapse open={checked}>
                <ul
                  className="pb-1 pl-7"
                  aria-busy={preview.needsExtensionNames}
                  aria-label={t('browser.import.extensions.list', 'Extensions to install')}
                >
                  {choices.map((item) => (
                    <li key={item.id}>
                      <label className="flex cursor-pointer items-start gap-3 rounded-md px-2 py-1.5 text-[13px] wrap-anywhere hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50">
                        <Checkbox
                          strongEdge
                          flat
                          className="mt-0.5"
                          checked={chosen.has(item.id)}
                          disabled={disabled}
                          onCheckedChange={(next) => {
                            if (!next && chosenIds.length === 1) {
                              document.getElementById(id)?.focus()
                            }
                            toggleExtension(item.id, next === true)
                          }}
                        />
                        <span className="min-w-0">{item.name}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </Collapse>
            )}
          </li>
        )
      })}
    </ul>
  )
}
