import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { AppState } from '@/store/types'

export type PairedMachinePagesState = Pick<
  AppState,
  'browserTabsByWorktree' | 'browserPagesByWorkspace' | 'remoteBrowserPageHandlesByPageId'
>

export type PairedMachinePage = {
  workspace: BrowserWorkspace
  page: BrowserPage
  remotePageId: string
}

/** A WSL host's pages in the frame's workspace that the machine sending the frame renders: only when
 *  the owner is a WSL host relayed through that same machine, else none. */
export function pairedMachinePages(
  state: PairedMachinePagesState,
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  ownerEnvironmentId: string
): PairedMachinePage[] {
  if (parseRelayedWslHostEnvironmentId(ownerEnvironmentId)?.pairedEnvironmentId !== environmentId) {
    return []
  }
  const pages: PairedMachinePage[] = []
  for (const workspace of state.browserTabsByWorktree[snapshot.worktree] ?? []) {
    for (const page of state.browserPagesByWorkspace[workspace.id] ?? []) {
      const handle = state.remoteBrowserPageHandlesByPageId[page.id]
      if (handle?.environmentId === ownerEnvironmentId) {
        pages.push({ workspace, page, remotePageId: handle.remotePageId })
      }
    }
  }
  return pages
}

/** Whether a page is a relayed WSL host's: the paired machine renders it, so its load error comes only
 *  from that machine's frame, never from the host's record of the page. */
export function isRelayedWslHostPage(
  state: Pick<AppState, 'remoteBrowserPageHandlesByPageId'>,
  pageId: string
): boolean {
  const environmentId = state.remoteBrowserPageHandlesByPageId[pageId]?.environmentId
  return environmentId !== undefined && parseRelayedWslHostEnvironmentId(environmentId) !== null
}
