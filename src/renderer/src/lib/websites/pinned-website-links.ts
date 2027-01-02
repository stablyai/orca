import { toast } from 'sonner'
import {
  PINNED_WEBSITES_OWNER_ID,
  pinnedWebsiteHost,
  type PinnedWebsite
} from '#shared/browser/pinned-websites'
import type { BrowserPage } from '#shared/browser/workspaces/browser-workspace-types'
import { translate } from '@/i18n/i18n'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { showWorkspaceTabs } from '@/lib/browser/navigation/http-link-browser-placement'
import { resolveNativeChatHttpLinkSourceOwner } from '@/lib/browser/navigation/native-chat-http-link-source-owner'
import { openUrlInTabBesideBrowserPage } from '@/lib/browser/palette/browser-page-tab-opening'
import { getWorkspaceClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { useAppStore } from '@/store/index'
import { readPinnedWebsites } from '@/lib/websites/pinned-websites'
import { websiteIdOfBrowser } from '@/store/pinned-website-browsers'

export const isPinnedWebsiteBrowserPage = (page: Pick<BrowserPage, 'worktreeId'>): boolean =>
  page.worktreeId === PINNED_WEBSITES_OWNER_ID

/** The open workspace's browser takes the link, when that browser runs on this computer as the site does. */
function localWorkspaceForLinks(): string | null {
  const state = useAppStore.getState()
  const worktreeId = state.activeWorktreeId
  return worktreeId &&
    resolveNativeChatHttpLinkSourceOwner(state, worktreeId).kind === 'local' &&
    getWorkspaceClientCreationActionPolicy(state, worktreeId)['managed-browser'].state === 'enabled'
    ? worktreeId
    : null
}

type WebsiteLink = { url: string; activate: boolean; referrerToken?: string; openedPageId?: string }

/** A website browses from this computer, so its localhost is never the open remote workspace's. */
function openInDefaultBrowser(url: string): null {
  openAppHttpLink(url, { destination: 'system', localSource: true })
  return null
}

function openInWorkspaceTab(
  sourcePageId: string,
  worktreeId: string,
  link: WebsiteLink
): string | null {
  const opened = openUrlInTabBesideBrowserPage({ ...link, sourcePageId, worktreeId })
  if (link.activate) {
    showWorkspaceTabs(useAppStore.getState(), worktreeId)
  } else {
    toast(
      translate('websites.openedInTab', 'Opened {{host}} in a browser tab', {
        host: pinnedWebsiteHost(link.url)
      })
    )
  }
  return opened
}

/** A pinned website has no tabs of its own: explicit in-Orca opens stay in Orca and never fall back to the OS browser. */
export function openPinnedWebsiteLinkInOrca(
  sourcePageId: string,
  link: WebsiteLink
): string | null {
  const worktreeId = localWorkspaceForLinks()
  if (!worktreeId) {
    toast.info(
      translate(
        'websites.openInOrcaNeedsLocalWorkspace',
        'Select a local workspace to open this in a browser tab.'
      ),
      { id: 'pinned-website-open-in-orca-unavailable' }
    )
    return null
  }
  return openInWorkspaceTab(sourcePageId, worktreeId, link)
}

/** A link that asks for a tab by itself opens where the site's setting says. */
export function openLinkFromPinnedWebsite(page: BrowserPage, link: WebsiteLink): string | null {
  const site: PinnedWebsite | undefined = readPinnedWebsites().find(
    ({ id }) => id === websiteIdOfBrowser({ id: page.workspaceId })
  )
  if (!site) {
    return null
  }
  if (site.links === 'system') {
    return openInDefaultBrowser(link.url)
  }
  const worktreeId = localWorkspaceForLinks()
  return worktreeId ? openInWorkspaceTab(page.id, worktreeId, link) : openInDefaultBrowser(link.url)
}
