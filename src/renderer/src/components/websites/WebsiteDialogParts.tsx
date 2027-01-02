import { useId, useMemo, useRef, useState } from 'react'
import { ImageUp } from 'lucide-react'
import { BrowserFavicon } from '@/components/browser-pane/describe-page/browser-favicon'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  prepareBrowserHistoryEntries,
  rankBrowserTopSites
} from '@/lib/browser/history/browser-history-match'
import {
  WEBSITE_ICON_FILE_TYPES,
  readWebsiteIconFile
} from '@/lib/websites/pinned-website-identity'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  parsePinnedWebsiteAddress,
  pinnedWebsiteDisplayUrl,
  pinnedWebsiteImage,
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

type IconSite = Pick<PinnedWebsite, 'name' | 'icon' | 'iconUrl' | 'customIconUrl' | 'color'>

function IconSwatch({
  site,
  selected,
  label,
  onChoose
}: {
  site: IconSite
  selected: boolean
  label: string
  onChoose: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      className={swatchClass}
      aria-pressed={selected}
      aria-label={label}
      title={label}
      onClick={onChoose}
    >
      <WebsiteIcon site={site} size={20} />
    </button>
  )
}

/** The site's icon, an image of your own, or a letter. An uploaded image stays available next to the others. */
export function IconChoices({
  site,
  onChoose
}: {
  site: IconSite
  onChoose: (choice: Partial<Pick<PinnedWebsite, 'icon' | 'customIconUrl' | 'color'>>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const fileInput = useRef<HTMLInputElement>(null)
  const [failed, setFailed] = useState(false)
  const showsImage = pinnedWebsiteImage(site) !== null
  const readFile = async (file: File | undefined): Promise<void> => {
    if (!file) {
      return
    }
    const customIconUrl = await readWebsiteIconFile(file)
    setFailed(customIconUrl === null)
    if (customIconUrl) {
      onChoose({ icon: 'custom', customIconUrl })
    }
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] leading-none font-medium">{t('websites.icon', 'Icon')}</p>
        <Button
          type="button"
          variant="ghost-muted"
          size="xs"
          onClick={() => fileInput.current?.click()}
        >
          <ImageUp />
          {t('websites.iconUpload', 'Upload image…')}
        </Button>
        <input
          ref={fileInput}
          type="file"
          hidden
          accept={WEBSITE_ICON_FILE_TYPES}
          onChange={(event) => {
            void readFile(event.target.files?.[0])
            // The same file can be picked again after a failure.
            event.target.value = ''
          }}
        />
      </div>
      <div role="group" aria-label={t('websites.icon', 'Icon')} className="flex flex-wrap gap-0.5">
        {site.iconUrl ? (
          <IconSwatch
            site={{ ...site, icon: 'site' }}
            selected={showsImage && site.icon === 'site'}
            label={t('websites.iconFromSite', 'The site’s own icon')}
            onChoose={() => onChoose({ icon: 'site' })}
          />
        ) : null}
        {site.customIconUrl ? (
          <IconSwatch
            site={{ ...site, icon: 'custom' }}
            selected={showsImage && site.icon === 'custom'}
            label={t('websites.iconCustom', 'Your image')}
            onChoose={() => onChoose({ icon: 'custom' })}
          />
        ) : null}
        {AUTO_REPO_COLORS.map((color) => (
          <IconSwatch
            key={color}
            site={{ ...site, icon: 'letter', color }}
            selected={!showsImage && site.color === color}
            label={t('websites.iconLetter', 'Letter on {{color}}', { color })}
            onChoose={() => onChoose({ icon: 'letter', color })}
          />
        ))}
      </div>
      {failed ? (
        <p role="alert" className="text-xs text-destructive">
          {t(
            'websites.iconFailed',
            'Couldn’t use that image. Try a PNG, JPEG, WebP, SVG or ICO file up to 10 MB.'
          )}
        </p>
      ) : null}
    </div>
  )
}
