import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import type { AppState } from '@/store/types'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import type { BrowserWorkspace } from '#shared/browser/workspaces/browser-workspace-types'

const SHOWN_PAGE_TIMEOUT_MS = 2_000

export function buildDuplicatedBrowserTabOptions(
  source: Pick<BrowserWorkspace, 'title' | 'sessionProfileId' | 'sessionPartition'>
): {
  title: string
  sessionProfileId: string | null
  sessionPartition: string | null
} {
  return {
    title: source.title,
    sessionProfileId: source.sessionProfileId ?? null,
    sessionPartition: source.sessionPartition ?? null
  }
}

/** A page streamed from a server moves on while its tab is hidden, so the server says where it is and in which profile. */
export async function readDuplicatedRemoteBrowserPage(
  state: Pick<AppState, 'remoteBrowserPageHandlesByPageId'>,
  source: Pick<BrowserWorkspace, 'activePageId' | 'pageIds' | 'sessionProfileId' | 'url'>,
  worktreeId: string,
  environmentId: string
): Promise<{ url: string; profileId: string }> {
  const pageId = source.activePageId ?? source.pageIds?.[0]
  const handle = pageId ? state.remoteBrowserPageHandlesByPageId[pageId] : undefined
  const known = {
    url: source.url,
    profileId:
      handle && !handle.staged && !handle.restoredFromSession
        ? (handle.browserProfileId ?? 'default')
        : (handle?.browserProfileId ?? source.sessionProfileId ?? 'default')
  }
  // The server may not know the profile of a page that runs on a desktop.
  if (!pageId || handle?.staged || handle?.placement?.kind === 'client') {
    return known
  }
  try {
    const { tab } = await callRuntimeRpc(
      { kind: 'environment', environmentId },
      'browser.tabShow',
      // A tab not shown since this desktop started has no handle and goes by the server's page id.
      { worktree: toRuntimeWorktreeSelector(worktreeId), page: handle?.remotePageId ?? pageId },
      { timeoutMs: SHOWN_PAGE_TIMEOUT_MS, suppressFeatureInteraction: true }
    )
    // Both or neither: an address must not open in a profile that belongs to another one.
    return tab.url && tab.profileId
      ? { url: redactKagiSessionToken(tab.url), profileId: tab.profileId }
      : known
  } catch {
    return known
  }
}
