import { useId, useMemo } from 'react'
import { BrowserFavicon } from '@/components/browser-pane/describe-page/browser-favicon'
import { useTranslate } from '@/i18n/use-translate'
import {
  prepareBrowserHistoryEntries,
  rankBrowserTopSites
} from '@/lib/browser/history/browser-history-match'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  parsePinnedWebsiteAddress,
  pinnedWebsiteDisplayUrl,
  pinnedWebsiteNameFromUrl,
  type PinnedWebsite
} from '#shared/browser/pinned-websites'
import { AUTO_REPO_COLORS } from '#shared/repository/appearance/repo-badge-color'
import { WebsiteIcon } from '@/components/plugins/pages/WebsiteIcon'

const SUGGESTION_LIMIT = 4

/** Sites visited most in Orca's browser, as one-click answers to an empty address. */
export function HistorySuggestions({
  pinned,
  onPick
}: {
  pinned: readonly PinnedWebsite[]
  onPick: (url: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const headingId = useId()
  const history = useAppStoreKey('browserUrlHistory')
  const suggestions = useMemo(() => {
    const taken = new Set(pinned.map((site) => site.url))
    return rankBrowserTopSites({ prepared: prepareBrowserHistoryEntries(history), limit: 30 })
      .filter((entry) => {
        const address = parsePinnedWebsiteAddress(entry.url)
        return address.kind === 'ok' && !taken.has(address.url)
      })
      .slice(0, SUGGESTION_LIMIT)
  }, [history, pinned])
  if (suggestions.length === 0) {
    return null
  }
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1">
      <h3 id={headingId} className="text-2xs font-medium text-muted-foreground">
        {t('websites.fromHistory', 'Sites you visit')}
      </h3>
      <ul className="-mx-2 flex flex-col">
        {suggestions.map((entry) => (
          <li key={entry.normalizedUrl}>
            <button
              type="button"
              onClick={() => onPick(entry.url)}
              className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-[13px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <BrowserFavicon
                faviconUrl={entry.faviconUrl}
                className="size-4"
                fallbackClassName="text-muted-foreground"
              />
              <span className="shrink-0 font-medium">{pinnedWebsiteNameFromUrl(entry.url)}</span>
              <span className="min-w-0 truncate text-muted-foreground">
                {pinnedWebsiteDisplayUrl(entry.url)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

const swatchClass =
  'flex size-8 items-center justify-center rounded-md outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-accent aria-pressed:ring-2 aria-pressed:ring-ring aria-pressed:ring-inset'

export function IconChoices({
  site,
  onChoose
}: {
  site: Pick<PinnedWebsite, 'name' | 'icon' | 'iconUrl' | 'color'>
  onChoose: (choice: Pick<PinnedWebsite, 'icon'> & { color?: string }) => void
}): React.JSX.Element {
  const t = useTranslate()
  const showsSiteIcon = site.icon === 'site' && site.iconUrl !== null
  return (
    <div role="group" aria-label={t('websites.icon', 'Icon')} className="flex flex-wrap gap-0.5">
      {site.iconUrl ? (
        <button
          type="button"
          className={swatchClass}
          aria-pressed={showsSiteIcon}
          aria-label={t('websites.iconFromSite', 'The site’s own icon')}
          title={t('websites.iconFromSite', 'The site’s own icon')}
          onClick={() => onChoose({ icon: 'site' })}
        >
          <WebsiteIcon site={{ ...site, icon: 'site' }} size={20} />
        </button>
      ) : null}
      {AUTO_REPO_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          className={swatchClass}
          aria-pressed={!showsSiteIcon && site.color === color}
          aria-label={t('websites.iconLetter', 'Letter on {{color}}', { color })}
          onClick={() => onChoose({ icon: 'letter', color })}
        >
          <WebsiteIcon site={{ ...site, icon: 'letter', color }} size={20} />
        </button>
      ))}
    </div>
  )
}
