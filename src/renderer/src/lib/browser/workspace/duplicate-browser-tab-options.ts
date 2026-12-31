import { translate } from '@/i18n/i18n'
import { runtimeHostsPagesOnThisDesktop } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { createWebRuntimeSessionBrowserTabOnHost } from '@/runtime/browser/creation/web-runtime-browser-creation'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { resolveWebSessionVisibleTabId } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import { useAppStore } from '@/store/index'
import { isClientHostedBrowserPageHandle } from '@/store/slices/browser/hosts/browser-host-state'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import { BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'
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

/** The list answers while the page loads; `browser.tabShow` waits for the load, but also finds a page the list leaves out. */
async function readServerPage(
  environmentId: string,
  worktree: string,
  page: string
): Promise<BrowserTabInfo> {
  const target = { kind: 'environment', environmentId } as const
  const options = { timeoutMs: 5_000, suppressFeatureInteraction: true }
  const { tabs } = await callRuntimeRpc(target, 'browser.tabList', { worktree }, options)
  const listed = tabs.find((tab) => tab.browserPageId === page)
  return listed?.profileId && listed.loaded !== false
    ? listed
    : (await callRuntimeRpc(target, 'browser.tabShow', { worktree, page }, options)).tab
}

/** A streamed page can have moved on while hidden, so its server says what to copy; without an answer nothing opens. */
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
  let page: { url: string; profileId: string; focusOnCreate?: boolean } | null = {
    url: source.url,
    profileId: resolveDuplicatedRemoteBrowserProfileId(before, source)
  }
  if (pageId && !clientHosted && !handle?.staged) {
    const shown = await readServerPage(
      environmentId,
      toRuntimeWorktreeSelector(worktreeId),
      handle?.remotePageId ?? pageId
    )
      .then(({ url, profileId }) => {
        // A page still blank, or one a script built, has no address another page could open.
        const copied = !url || url.startsWith('blob:') ? source.url : url
        return profileId
          ? { url: redactKagiSessionToken(copied || 'about:blank'), profileId }
          : null
      })
      .catch(() => null)
    const now = useAppStore.getState()
    if (!now.browserTabsByWorktree[worktreeId]?.some((row) => row.id === source.id)) {
      return
    }
    const stayed =
      now.activeWorktreeId === before.activeWorktreeId &&
      now.activeWorkspaceExecutionHostId === before.activeWorkspaceExecutionHostId &&
      resolveWebSessionVisibleTabId(now, worktreeId) ===
        resolveWebSessionVisibleTabId(before, worktreeId)
    page = shown && { ...shown, focusOnCreate: stayed }
  }
  const created =
    page &&
    (await createWebRuntimeSessionBrowserTabOnHost(
      { ...placement, ...page, worktreeId, selectWorktree: page.focusOnCreate },
      environmentId
    ))
  if (created) {
    return
  }
  const capabilities = readRuntimeHostStatusEntry(environmentId)?.status?.capabilities
  // Such a server refuses to open another profile's page on this computer, so say that.
  const opensDefaultOnly =
    page &&
    page.profileId !== 'default' &&
    capabilities &&
    !capabilities.includes(BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY) &&
    runtimeHostsPagesOnThisDesktop(useAppStore.getState(), environmentId)
  throw new Error(
    opensDefaultOnly
      ? translate(
          'auto.components.tab.group.useTabGroupCreationCommands.duplicateBrowserTabDefaultOnly',
          'Not duplicated: this tab uses another browser profile, and its server can open pages on this computer only in the Default profile.'
        )
      : translate(
          'auto.components.tab.group.useTabGroupCreationCommands.duplicateBrowserTabFailed',
          'The paired runtime could not duplicate the managed browser tab.'
        )
  )
}
