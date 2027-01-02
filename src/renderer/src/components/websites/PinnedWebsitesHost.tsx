import { Suspense, useLayoutEffect } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { useOpenPluginPage } from '@/components/plugins/pages/plugin-pages'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  PINNED_WEBSITES_OWNER_ID,
  isWebsitePageKey,
  websiteIdOfPageKey
} from '#shared/browser/pinned-websites'
import { useWebsiteDialogStore } from '@/lib/websites/pinned-websites'
import {
  ensureWebsiteBrowser,
  usePendingWebsiteUnpinsStore,
  websiteIdOfBrowser
} from '@/store/pinned-website-browsers'

const WebsiteView = lazyWithRetry(() => import('./WebsiteView'), { reloadKey: 'website-view' })
const WebsiteDialog = lazyWithRetry(() => import('./WebsiteDialog'), {
  reloadKey: 'website-dialog'
})

/** Every website opened in this window, kept here so switching pages never reloads one. */
export function PinnedWebsitesHost(): React.JSX.Element {
  const sites = useAppStoreKey('settings', (settings) => settings?.pinnedWebsites)
  const browsers = useAppStoreEntry('browserTabsByWorktree', PINNED_WEBSITES_OWNER_ID)
  const pendingUnpins = usePendingWebsiteUnpinsStore((state) => state.byWebsiteId)
  const openKey = useOpenPluginPage()?.tabKey
  const openId = openKey && isWebsitePageKey(openKey) ? websiteIdOfPageKey(openKey) : null
  const openSite = sites?.find((site) => site.id === openId)
  const openBrowserMissing =
    openSite !== undefined &&
    !browsers?.some((browser) => websiteIdOfBrowser(browser) === openSite.id)
  const dialogUsed = useWebsiteDialogStore((state) => state.session > 0)
  useLayoutEffect(() => {
    if (openSite && openBrowserMissing) {
      ensureWebsiteBrowser(openSite)
    }
  }, [openBrowserMissing, openSite])
  return (
    <Suspense fallback={null}>
      {browsers?.map((browser) => {
        const websiteId = websiteIdOfBrowser(browser)
        const liveSite = sites?.find(({ id }) => id === websiteId)
        const site = liveSite ?? pendingUnpins[websiteId]?.site
        return site ? (
          <RecoverableRenderErrorBoundary
            key={browser.id}
            boundaryId="page.website"
            surface="page"
            resetKey={browser.id}
          >
            <WebsiteView
              site={site}
              browser={browser}
              active={liveSite !== undefined && liveSite.id === openId}
              suspended={liveSite === undefined}
            />
          </RecoverableRenderErrorBoundary>
        ) : null
      })}
      {/* Its own boundary: sharing one, loading the dialog would hide every open site and drop its page. */}
      <Suspense fallback={null}>{dialogUsed ? <WebsiteDialog /> : null}</Suspense>
    </Suspense>
  )
}
