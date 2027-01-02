import { Pencil, PinOff } from 'lucide-react'
import { canPinWebsites, openWebsitePage } from '@/lib/websites/website-page-access'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { openWebsiteDialog, unpinWebsite } from '@/lib/websites/pinned-websites'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { pinnedWebsiteDisplayUrl } from '#shared/browser/pinned-websites'
import { WebsiteIcon } from '../pages/WebsiteIcon'

/** Pinned websites in one row on the Plugins page; hidden ones too, since here a hidden one is found again. */
export function WebsitesPluginGroup(): React.JSX.Element | null {
  const t = useTranslate()
  const sites = useAppStoreKey('settings', (settings) => settings?.pinnedWebsites)
  if (!sites?.length || !canPinWebsites()) {
    return null
  }
  const title = t('websites.groupTitle', 'Websites')
  return (
    <section aria-label={title} className="flex flex-wrap items-center gap-2">
      <h3 className="mr-1 px-0.5 text-sm font-semibold">{title}</h3>
      {sites.map((site) => (
        <ContextMenu key={site.id}>
          <ContextMenuTrigger asChild>
            <button
              type="button"
              title={pinnedWebsiteDisplayUrl(site.url)}
              className="flex h-8 max-w-48 min-w-0 items-center gap-2 rounded-md border border-border bg-card px-2.5 text-[13px] font-medium text-card-foreground outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => void openWebsitePage(site.id)}
            >
              <WebsiteIcon site={site} size={16} />
              <span className="truncate">{site.name}</span>
            </button>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem
              onSelect={() => openWebsiteDialog({ kind: 'edit', websiteId: site.id })}
            >
              <Pencil className="size-3.5" />
              {t('websites.edit', 'Edit website…')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => void unpinWebsite(site.id)}>
              <PinOff className="size-3.5" />
              {t('websites.unpin', 'Unpin website')}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      ))}
    </section>
  )
}
