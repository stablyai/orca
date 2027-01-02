import { useCallback, useEffect, useMemo } from 'react'
import { EyeOff, Eye, Link, Pencil, Pin, PinOff, Undo2, X } from 'lucide-react'
import { toast } from 'sonner'
import { selectAppRailVisible } from '@/components/app-rail/app-rail-layout'
import {
  DeferredBrowserWorkspace,
  useBrowserOverlayPaintable
} from '@/components/browser-pane/assemble-chrome/DeferredBrowserContent'
import BrowserPane from '@/components/browser-pane/assemble-chrome/browser-workspace-pane'
import { WebsiteChromeContext } from '@/components/browser-pane/assemble-chrome/website-chrome-context'
import { BrowserExtensionSidePanelDock } from '@/components/browser-pane/extension-side-panel/BrowserExtensionSidePanelDock'
import { useMobilePageEscape } from '@/components/mobile/use-mobile-page-escape'
import { isPluginPageHidden, setPluginPageHidden } from '@/components/plugins/pages/plugin-pages'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  listBrowserPageViewportIdsInSlot,
  registerBrowserOverlaySlotViewport
} from '@/lib/browser/guest/browser-page-viewport'
import { replacePersistentWebview } from '@/lib/browser/guest/browser-webview-disposal'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  parsePinnedWebsiteAddress,
  pinnedWebsiteHost,
  websitePageKey,
  type PinnedWebsite
} from '#shared/browser/pinned-websites'
import type { BrowserWorkspace } from '#shared/browser/workspaces/browser-workspace-types'
import { savableWebsiteIcon } from '@/lib/websites/pinned-website-identity'
import {
  openWebsiteDialog,
  pinCurrentWebsitePage,
  savePinnedWebsiteChange,
  showPinnedAddress,
  unpinWebsite
} from '@/lib/websites/pinned-websites'
import { WebsiteIcon } from '@/components/plugins/pages/WebsiteIcon'
import { WebsiteSignInGuide } from './WebsiteSignInGuide'

function WebsiteTitle({ site }: { site: PinnedWebsite }): React.JSX.Element {
  const t = useTranslate()
  const railVisible = useAppStoreFields(['settings', 'appRailIntroStage'], selectAppRailVisible)
  const close = t('common.close', 'Close')
  return (
    <div className="flex min-w-0 shrink-0 items-center gap-2 pr-1.5 pl-1">
      {railVisible ? null : (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon-xs"
              variant="muted-field-icon"
              aria-label={close}
              onClick={appStoreActions.closePluginsPage}
            >
              <X className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {close}
          </TooltipContent>
        </Tooltip>
      )}
      <WebsiteIcon site={site} size={18} />
      <h1
        tabIndex={-1}
        data-plugin-page-title=""
        className="max-w-40 truncate text-[13px] font-semibold tracking-tight outline-none"
      >
        {site.name}
      </h1>
    </div>
  )
}

function WebsiteMenuItems({
  site,
  currentUrl
}: {
  site: PinnedWebsite
  currentUrl: string
}): React.JSX.Element {
  const t = useTranslate()
  const tabKey = websitePageKey(site.id)
  const hidden = useAppStoreKey('activityBarHidden', (ids) => isPluginPageHidden(ids, tabKey))
  const current = parsePinnedWebsiteAddress(currentUrl)
  const moved = current.kind === 'ok' && current.url !== site.url
  const pinnedElsewhere = useAppStoreKey(
    'settings',
    (settings) =>
      current.kind === 'ok' &&
      settings?.pinnedWebsites?.some((other) => other.url === current.url) === true
  )
  return (
    <>
      {moved ? (
        <>
          <DropdownMenuItem onSelect={() => showPinnedAddress(site)}>
            <Undo2 className="size-3.5" />
            {t('websites.backToPinned', 'Back to pinned page')}
          </DropdownMenuItem>
          {pinnedElsewhere ? null : (
            <DropdownMenuItem onSelect={() => void pinCurrentWebsitePage(site, current.url)}>
              <Pin className="size-3.5" />
              {t('websites.pinThisInstead', 'Pin this page instead')}
            </DropdownMenuItem>
          )}
        </>
      ) : null}
      <DropdownMenuItem
        onSelect={() =>
          void window.api.ui
            .writeClipboardText(currentUrl)
            .then(() => toast(t('websites.linkCopied', 'Link copied')))
        }
      >
        <Link className="size-3.5" />
        {t('websites.copyLink', 'Copy link')}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => openWebsiteDialog({ kind: 'edit', websiteId: site.id })}>
        <Pencil className="size-3.5" />
        {t('websites.edit', 'Edit website…')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => setPluginPageHidden(tabKey, !hidden)}>
        {hidden ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
        {hidden
          ? t('activityBar.show', 'Show {{name}}', { name: site.name })
          : t('activityBar.hide', 'Hide')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void unpinWebsite(site.id)}>
        <PinOff className="size-3.5" />
        {t('websites.unpin', 'Unpin website')}
      </DropdownMenuItem>
    </>
  )
}

/** One pinned website in Orca's own browser, full page. Hidden it keeps its page, as a background tab does. */
export default function WebsiteView({
  site,
  browser,
  active,
  suspended = false
}: {
  site: PinnedWebsite
  browser: BrowserWorkspace
  active: boolean
  suspended?: boolean
}): React.JSX.Element {
  const paintable = useBrowserOverlayPaintable(browser, active)
  const attachSlot = useCallback(
    (node: HTMLDivElement | null): void => {
      const stranded = node ? [] : listBrowserPageViewportIdsInSlot(browser.id)
      registerBrowserOverlaySlotViewport(browser.id, node)
      for (const pageId of stranded) {
        void replacePersistentWebview(pageId)
      }
    },
    [browser.id]
  )
  useMobilePageEscape(active ? appStoreActions.closePluginsPage : null)
  useEffect(() => {
    // Back and Forward keep focus while their arrow still works, as on a plugin page.
    if (active && !document.activeElement?.matches('.sidebar-toggle:enabled')) {
      document
        .querySelector<HTMLElement>(`[data-website-view="${browser.id}"] [data-plugin-page-title]`)
        ?.focus()
    }
  }, [active, browser.id])

  // A site that gave no icon when it was pinned (a local server, a page behind a login) shows one once visited.
  const visitedIcon =
    !suspended &&
    site.iconUrl === null &&
    pinnedWebsiteHost(browser.url) === pinnedWebsiteHost(site.url)
      ? browser.faviconUrl
      : null
  useEffect(() => {
    if (!visitedIcon || suspended) {
      return
    }
    let stale = false
    void savableWebsiteIcon(visitedIcon).then((iconUrl) => {
      if (iconUrl && !stale) {
        savePinnedWebsiteChange(site.id, (current) =>
          current.url === site.url && current.iconUrl === null ? { iconUrl } : null
        )
      }
    })
    return () => {
      stale = true
    }
  }, [site.id, site.url, visitedIcon, suspended])

  const pageId = browser.activePageId ?? browser.id
  const chrome = useMemo(
    () => ({
      leading: <WebsiteTitle site={site} />,
      menuItems: <WebsiteMenuItems site={site} currentUrl={browser.url} />,
      banner: suspended ? null : <WebsiteSignInGuide site={site} browserPageId={pageId} />
    }),
    [browser.url, pageId, site, suspended]
  )
  return (
    <main
      aria-label={site.name}
      data-website-view={browser.id}
      className={cn(
        'absolute inset-0 flex min-h-0 flex-col overflow-clip bg-background',
        !active && (paintable ? 'pointer-events-none opacity-0' : 'hidden')
      )}
      inert={!active}
      aria-hidden={!active}
    >
      <div ref={attachSlot} className="absolute inset-0 flex min-h-0 flex-col" />
      <BrowserExtensionSidePanelDock workspace={browser} isPaintable={paintable} />
      <WebsiteChromeContext value={chrome}>
        <DeferredBrowserWorkspace mountEligible={paintable} retainMounted={active}>
          <BrowserPane
            browserTab={browser}
            isActive={active}
            isWorktreeActive={active}
            chromeShortcutScope={active ? 'focused' : 'inactive'}
          />
        </DeferredBrowserWorkspace>
      </WebsiteChromeContext>
    </main>
  )
}
