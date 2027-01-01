import { runtimeHostsPagesOnThisDesktop } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import type { CreateWebRuntimeSessionBrowserTabArgs } from '@/runtime/browser/creation/web-runtime-browser-creation-context'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { useAppStore } from '@/store/index'
import { isClientHostedBrowserPageHandle } from '@/store/slices/browser/hosts/browser-host-state'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'
import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken
} from '#shared/browser/navigation/browser-url'
import { BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { BrowserWorkspace } from '#shared/browser/workspaces/browser-workspace-types'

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

/** What a copy of a server tab opens: both values as this window knows them, unless the server lists a newer pair. */
export function duplicatedRemoteBrowserPage(
  state: Pick<AppState, 'remoteBrowserPageHandlesByPageId'>,
  source: BrowserWorkspace,
  environmentId: string | null
): Pick<CreateWebRuntimeSessionBrowserTabArgs, 'url' | 'profileId' | 'resolvePage'> {
  const pageId = source.activePageId ?? source.pageIds?.[0]
  const handle = pageId ? state.remoteBrowserPageHandlesByPageId[pageId] : undefined
  const clientHosted = handle ? isClientHostedBrowserPageHandle(handle) : source.clientHost
  const known = {
    url: source.url,
    profileId: resolveDuplicatedRemoteBrowserProfileId(state, source)
  }
  return environmentId && pageId && !clientHosted && !handle?.staged
    ? {
        ...known,
        resolvePage: () =>
          readListedPage(environmentId, source.worktreeId, handle?.remotePageId ?? pageId)
      }
    : known
}

/** A streamed page can move on while hidden; null when its server lists no pair this desktop may open. */
async function readListedPage(
  environmentId: string,
  worktreeId: string,
  remotePageId: string
): Promise<{ url: string; profileId: string } | null> {
  // Not `browser.tabShow`: it waits until the page has loaded.
  const asked = callRuntimeRpc(
    { kind: 'environment', environmentId },
    'browser.tabList',
    { worktree: toRuntimeWorktreeSelector(worktreeId) },
    { timeoutMs: 5_000, suppressFeatureInteraction: true }
  )
  // One deadline: the call may first wait for a status check another reader started.
  const listed = await waitForPromiseWithSignal(asked, AbortSignal.timeout(5_000))
    .then(({ tabs }) => tabs.find((tab) => tab.browserPageId === remotePageId))
    .catch(() => undefined)
  const openable = listed?.url ? normalizeBrowserNavigationUrl(listed.url) : null
  return listed?.profileId &&
    openable &&
    // Servers refuse to open a file for a paired computer.
    !openable.startsWith('file:') &&
    canOpenProfile(environmentId, listed.profileId)
    ? { url: redactKagiSessionToken(listed.url), profileId: listed.profileId }
    : null
}

/** Some servers can open pages on this computer only in the Default profile. */
function canOpenProfile(environmentId: string, profileId: string): boolean {
  const capabilities = readRuntimeHostStatusEntry(environmentId)?.status?.capabilities
  return (
    profileId === 'default' ||
    !capabilities ||
    capabilities.includes(BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY) ||
    !runtimeHostsPagesOnThisDesktop(useAppStore.getState(), environmentId)
  )
}
