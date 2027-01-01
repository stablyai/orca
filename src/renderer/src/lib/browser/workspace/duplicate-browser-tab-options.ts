import { translate } from '@/i18n/i18n'
import { runtimeHostsPagesOnThisDesktop } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { createWebRuntimeSessionBrowserTabOnHost } from '@/runtime/browser/creation/web-runtime-browser-creation'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { resolveWebSessionVisibleTabId } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import { useAppStore } from '@/store/index'
import { isClientHostedBrowserPageHandle } from '@/store/slices/browser/hosts/browser-host-state'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'
import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken
} from '#shared/browser/navigation/browser-url'
import { BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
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

/** A streamed page can move on while hidden: copy address and profile as its server lists them, else both as this window knows them. */
export async function duplicateRemoteBrowserTab(
  source: BrowserWorkspace,
  environmentId: string,
  placement: { targetGroupId?: string; clientAfterTabId: string }
): Promise<void> {
  const { worktreeId } = source
  const before = useAppStore.getState()
  const pageId = source.activePageId ?? source.pageIds?.[0]
  const handle = pageId ? before.remoteBrowserPageHandlesByPageId[pageId] : undefined
  const clientHosted = handle ? isClientHostedBrowserPageHandle(handle) : source.clientHost
  let page = {
    url: source.url,
    profileId: resolveDuplicatedRemoteBrowserProfileId(before, source)
  }
  let focusOnCreate: boolean | undefined
  if (pageId && !clientHosted && !handle?.staged) {
    const pairing = captureRuntimeTargetPairing({ kind: 'environment', environmentId })
    // Not `browser.tabShow`: it waits until the page has loaded.
    const listed = await callRuntimeRpc(
      pairing.target,
      'browser.tabList',
      { worktree: toRuntimeWorktreeSelector(worktreeId) },
      { timeoutMs: 5_000, suppressFeatureInteraction: true }
    )
      .then(({ tabs }) =>
        tabs.find((tab) => tab.browserPageId === (handle?.remotePageId ?? pageId))
      )
      .catch(() => undefined)
    // The create below would use a new pairing, which can be another server.
    pairing.assertCurrent()
    const openable = listed?.url ? normalizeBrowserNavigationUrl(listed.url) : null
    if (
      listed?.profileId &&
      openable &&
      // Servers refuse to open a file for a paired computer.
      !openable.startsWith('file:') &&
      canOpenProfile(environmentId, listed.profileId)
    ) {
      page = { url: redactKagiSessionToken(listed.url), profileId: listed.profileId }
    }
    const now = useAppStore.getState()
    focusOnCreate =
      now.activeWorktreeId === before.activeWorktreeId &&
      now.activeWorkspaceExecutionHostId === before.activeWorkspaceExecutionHostId &&
      resolveWebSessionVisibleTabId(now, worktreeId) ===
        resolveWebSessionVisibleTabId(before, worktreeId)
  }
  const created = await createWebRuntimeSessionBrowserTabOnHost(
    { ...placement, ...page, worktreeId, focusOnCreate, selectWorktree: focusOnCreate },
    environmentId
  )
  if (!created) {
    throw new Error(
      translate(
        'auto.components.tab.group.useTabGroupCreationCommands.duplicateBrowserTabFailed',
        'The paired runtime could not duplicate the managed browser tab.'
      )
    )
  }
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
