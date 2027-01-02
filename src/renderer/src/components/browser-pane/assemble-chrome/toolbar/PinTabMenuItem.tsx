import { Pin, PinOff } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { pinBrowserTab } from '@/lib/websites/pin-website-address'
import { canPinWebsites } from '@/lib/websites/website-page-access'
import { unpinWebsite } from '@/lib/websites/pinned-websites'
import { useAppStore } from '@/store/index'
import { findPage } from '@/store/slices/browser/pages/browser-page-records'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { parsePinnedWebsiteAddress } from '#shared/browser/pinned-websites'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'

/** "Pin to app rail" in a browser tab's menu, or "Unpin" on a page that is pinned. */
export function PinTabMenuItem({
  browserPageId,
  worktreeId,
  profileId,
  url
}: {
  browserPageId: string
  worktreeId: string
  profileId: string | null
  url: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const sites = useAppStoreKey('settings', (settings) => settings?.pinnedWebsites)
  const workspaceIsLocal = useAppStoreFields(
    workspaceOwnerKeys,
    (state) => getExecutionHostIdForWorktree(state, worktreeId) === LOCAL_EXECUTION_HOST_ID
  )
  const address = parsePinnedWebsiteAddress(url)
  // A remote workspace's localhost is another machine's, which a pinned website never reaches.
  if (address.kind !== 'ok' || (address.local && !workspaceIsLocal) || !canPinWebsites()) {
    return null
  }
  const pinned = sites?.find((site) => site.url === address.url)
  if (pinned) {
    return (
      <DropdownMenuItem onSelect={() => void unpinWebsite(pinned.id)}>
        <PinOff className="size-3.5" />
        {t('websites.unpinFromRail', 'Unpin from app rail')}
      </DropdownMenuItem>
    )
  }
  return (
    <DropdownMenuItem
      onSelect={() => {
        const page = findPage(useAppStore.getState().browserPagesByWorkspace, browserPageId)
        void pinBrowserTab({
          url: address.url,
          faviconUrl: page?.faviconUrl ?? null,
          // A local address says nothing about the site, and Orca asks no local server for its name.
          name: address.local ? page?.title : undefined,
          profileId
        })
      }}
    >
      <Pin className="size-3.5" />
      {t('websites.pinToRail', 'Pin to app rail')}
    </DropdownMenuItem>
  )
}
