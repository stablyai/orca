import type { BrowserPageAddress } from '@/runtime/browser/creation/web-runtime-browser-creation-context'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { isClientHostedBrowserPageHandle } from '@/store/slices/browser/hosts/browser-host-state'
import type { AppState } from '@/store/types'
import { isBlankBrowserUrl } from '#shared/browser/browser-blank-page'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import type { BrowserWorkspace } from '#shared/browser/workspaces/browser-workspace-types'

const SHOWN_PAGE_WAIT_MS = 2_000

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

function resolveDuplicatedRemoteBrowserProfileId(
  state: Pick<AppState, 'remoteBrowserPageHandlesByPageId'>,
  source: Pick<BrowserWorkspace, 'activePageId' | 'pageIds' | 'sessionProfileId'>
): string {
  const pageId = source.activePageId ?? source.pageIds?.[0]
  const handle = pageId ? state.remoteBrowserPageHandlesByPageId[pageId] : undefined
  return handle && !handle.staged && !handle.restoredFromSession
    ? (handle.browserProfileId ?? 'default')
    : (handle?.browserProfileId ?? source.sessionProfileId ?? 'default')
}

/** What this desktop last knew of the page, and what its server says now: a streamed page moves on while its tab is hidden. */
export function readDuplicatedRemoteBrowserPage(
  state: Pick<AppState, 'remoteBrowserPageHandlesByPageId'>,
  source: Pick<
    BrowserWorkspace,
    'activePageId' | 'pageIds' | 'sessionProfileId' | 'url' | 'clientHost'
  >,
  worktreeId: string,
  environmentId: string
): BrowserPageAddress & { shownPage?: Promise<BrowserPageAddress> } {
  const known = {
    url: source.url,
    profileId: resolveDuplicatedRemoteBrowserProfileId(state, source)
  }
  const pageId = source.activePageId ?? source.pageIds?.[0]
  const handle = pageId ? state.remoteBrowserPageHandlesByPageId[pageId] : undefined
  // The server may not know the profile of a page that runs on a desktop.
  const isStreamed = handle
    ? handle.environmentId === environmentId &&
      !handle.staged &&
      !isClientHostedBrowserPageHandle(handle)
    : !source.clientHost
  // A tab not shown since this desktop started has no handle and goes by the server's page id.
  const remotePageId = handle?.remotePageId ?? pageId
  if (!isStreamed || !remotePageId) {
    return known
  }
  // Without an answer the known address may be of another profile; only all-Default tabs can't mix them up.
  const profileId = [known.profileId, source.sessionProfileId].find((id) => id && id !== 'default')
  const unanswered = profileId ? { url: 'about:blank', profileId } : known
  return {
    ...known,
    shownPage: readShownPage(environmentId, worktreeId, remotePageId).then(
      (shown) => shown ?? unanswered
    )
  }
}

/** A server refuses the rest from a desktop, such as file: and its own error pages. */
function isOpenableUrl(url: string): boolean {
  return isBlankBrowserUrl(url) || /^https?:/i.test(url)
}

/** Null when the server is slow, too old or can't say; the timer also covers waking the host, which the call's limit does not. */
function readShownPage(
  environmentId: string,
  worktreeId: string,
  page: string
): Promise<BrowserPageAddress | null> {
  const answer = callRuntimeRpc(
    { kind: 'environment', environmentId },
    'browser.tabShow',
    { worktree: toRuntimeWorktreeSelector(worktreeId), page },
    { timeoutMs: SHOWN_PAGE_WAIT_MS, suppressFeatureInteraction: true }
  ).then(
    // Both or neither: an address must not open in a profile that belongs to another one.
    ({ tab: { url, profileId } }) =>
      profileId && isOpenableUrl(url)
        ? { url: isBlankBrowserUrl(url) ? 'about:blank' : redactKagiSessionToken(url), profileId }
        : null,
    () => null
  )
  return Promise.race([
    answer,
    new Promise<null>((resolve) => setTimeout(resolve, SHOWN_PAGE_WAIT_MS, null))
  ])
}
