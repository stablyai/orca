import { useAppStoreFields } from '@/store/use-app-store-keys'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { getBrowserPageRuntimeEnvironmentId } from '../../../../../shared/browser/browser-page-runtime-owner'
import { getBrowserPagesForWorkspace } from '../../browser-pane/assemble-chrome/browser-pane-page-selection'
import { getLiveBrowserUrl } from '@/lib/browser/navigation/live-browser-url-registry'
import {
  getOpenableExternalUrl,
  getRemoteRoutedOpenableExternalUrl,
  getSshRoutedOpenableExternalUrl
} from '../../browser-pane/describe-page/browser-page-url-display'
import {
  useSshRoutedPagePortForwards,
  useSshWorkspaceBrowsesThroughHost
} from '../../browser-pane/assemble-chrome/profile-routing/use-ssh-workspace-browser-route'
import type { PortForwardEntry } from '../../../../../shared/remote-runtime/ssh/ssh-types'

/** The tab's live URL resolved the way its page's own open menus do: a server host's loopback stays
 *  unreachable (null), an SSH host's loopback maps to its forward, and the rest opens as browsed. */
export function useOpenableBrowserTabUrl(tab: BrowserWorkspace): {
  url: string | null
  sshRouted: boolean
  sshPortForwards: readonly PortForwardEntry[]
} {
  // A server-hosted page browses through that server, whose loopback this desktop cannot reach.
  const serverHosted = useAppStoreFields(
    [...workspaceOwnerKeys, 'browserPagesByWorkspace'],
    (s) => {
      if (tab.clientHost?.desktopOnly) {
        return false
      }
      const pages = getBrowserPagesForWorkspace(s.browserPagesByWorkspace, tab.id)
      const page = pages.find((candidate) => candidate.id === tab.activePageId) ?? pages[0]
      return Boolean(
        page &&
        getBrowserPageRuntimeEnvironmentId(
          page,
          runtimeEnvironmentIdOrLocalUnlessTwin(s, tab.worktreeId)
        )
      )
    }
  )
  const sshRouted = useSshWorkspaceBrowsesThroughHost(tab.worktreeId) && !serverHosted
  const sshPortForwards = useSshRoutedPagePortForwards(tab.worktreeId, sshRouted)
  const liveUrl = getLiveBrowserUrl(tab.id) ?? tab.url
  const url = serverHosted
    ? getRemoteRoutedOpenableExternalUrl(liveUrl)
    : sshRouted
      ? getSshRoutedOpenableExternalUrl(liveUrl, sshPortForwards)
      : getOpenableExternalUrl(liveUrl)
  return { url, sshRouted, sshPortForwards }
}
