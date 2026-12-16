import { showClientCreationActionError } from '@/lib/workspace/creation/surface-policy/client-creation-action-error'
import { createWebRuntimeSessionBrowserTabOnHost } from '@/runtime/browser/creation/web-runtime-browser-creation'
import type { WebRuntimeBrowserCreationFailureInfo } from '@/runtime/browser/creation/web-runtime-browser-creation-context'
import { isQuietBrowserCreationEnd } from '@/runtime/browser/creation/web-runtime-browser-creation-failure'
import { StagedWebRuntimeBrowserTabCancelledError } from '@/runtime/browser/creation/web-runtime-browser-tab-staging'
import { useAppStore } from '@/store/index'
import { isClientHostedBrowserPageHandle } from '@/store/slices/browser/hosts/browser-host-state'
import { findPage, findWorkspace } from '@/store/slices/browser/pages/browser-page-records'
import { redactKagiSessionToken } from '../../../../../shared/browser/navigation/browser-url'
import { resolveBrowserSourceUnifiedTab } from '../workspace/browser-workspace-source-resolution'
import { openUrlInTabBesideBrowserPage } from './browser-page-tab-opening'

export function isClientHostedBrowserSourcePage(browserPageId: string): boolean {
  const handle = useAppStore.getState().remoteBrowserPageHandlesByPageId?.[browserPageId]
  return handle ? isClientHostedBrowserPageHandle(handle) : false
}

/** Creates a paired-server tab beside a client-hosted page and resolves with its materialized page id. */
export async function createClientHostedTabBesideBrowserPage(args: {
  sourcePageId: string
  worktreeId?: string
  url: string
  activate: boolean
  placementPreference?: 'auto' | 'client'
  onOpened?: (pageId: string) => void
  isCurrentRequest?: () => boolean
}): Promise<{ browserPageId: string; worktreeId: string }> {
  const store = useAppStore.getState()
  const sourcePage = findPage(store.browserPagesByWorkspace, args.sourcePageId)
  const handle = store.remoteBrowserPageHandlesByPageId?.[args.sourcePageId]
  const worktreeId = args.worktreeId ?? sourcePage?.worktreeId
  const environmentId =
    handle?.environmentId?.trim() || sourcePage?.browserRuntimeEnvironmentId?.trim() || null
  if (
    !worktreeId ||
    !environmentId ||
    (args.placementPreference === 'client' && (!handle || !isClientHostedBrowserPageHandle(handle)))
  ) {
    throw new Error('The source remote browser tab is no longer open on this device.')
  }
  const sourceTab = sourcePage
    ? findWorkspace(store.browserTabsByWorktree, sourcePage.workspaceId)
    : null
  // A snapshot-backed handle is authoritative: omitting browserProfileId means Default, never a stale workspace profile.
  const hasSnapshotHandle = Boolean(handle && !handle.staged && !handle.restoredFromSession)
  const profileId = hasSnapshotHandle
    ? handle?.browserProfileId
    : (handle?.browserProfileId ?? sourceTab?.sessionProfileId)
  const sourceUnifiedTab = resolveBrowserSourceUnifiedTab(store, args.sourcePageId, worktreeId)
  let materializedPageId: string | null = null
  let failure: WebRuntimeBrowserCreationFailureInfo | null = null
  const created: unknown = await createWebRuntimeSessionBrowserTabOnHost(
    {
      worktreeId,
      url: args.url,
      ...(profileId ? { profileId } : {}),
      ...(args.placementPreference ? { placementPreference: args.placementPreference } : {}),
      ...(sourceUnifiedTab ? { clientAfterTabId: sourceUnifiedTab.id } : {}),
      onMaterialized: (pageId) => {
        materializedPageId = pageId
        args.onOpened?.(pageId)
      },
      focusOnCreate: args.activate,
      selectWorktree: false,
      stagedTitle: redactKagiSessionToken(args.url),
      stagedFocusAddressBar: false,
      failureLogMode: 'operation-only',
      isCurrentRequest: args.isCurrentRequest,
      onFailure: (info) => (failure = info)
    },
    environmentId
  ).catch((error: unknown) => error)
  if (created === true && materializedPageId) {
    return { browserPageId: materializedPageId, worktreeId }
  }
  // A tab closed while it opened, or one a newer request replaced, ends as the same cancel a close
  // before create throws.
  if (isQuietBrowserCreationEnd(created, failure, args.isCurrentRequest)) {
    throw new StagedWebRuntimeBrowserTabCancelledError()
  }
  throw created instanceof Error
    ? created
    : new Error('Could not open the browser tab on this device.')
}

export function openClientHostedUrlBesideBrowserPage(args: {
  sourcePageId: string
  worktreeId: string
  url: string
  activate: boolean
  onOpened?: (pageId: string) => void
  isCurrentRequest?: () => boolean
}): void {
  const store = useAppStore.getState()
  const sourcePage = findPage(store.browserPagesByWorkspace, args.sourcePageId)
  const handle = store.remoteBrowserPageHandlesByPageId?.[args.sourcePageId]
  const environmentId =
    handle?.environmentId?.trim() || sourcePage?.browserRuntimeEnvironmentId?.trim() || null
  // A client-hosted row with no named runtime cannot ask the paired host, so keep the local opener.
  if (!environmentId) {
    openUrlInTabBesideBrowserPage(args)
    return
  }
  // Why not createBrowserTab: that lands in the streamed pane, which a headless runtime cannot show.
  // Omit placementPreference so preparation uses the same auto choice as the new-tab button.
  void createClientHostedTabBesideBrowserPage(args).catch((error: unknown) => {
    if (!(error instanceof StagedWebRuntimeBrowserTabCancelledError)) {
      showClientCreationActionError(error)
    }
  })
}

/** Local pages keep createBrowserTab. Client-hosted pages on a paired server follow the new-tab route. */
export function openLinkInNewBrowserTab(args: {
  sourcePageId: string
  worktreeId: string
  url: string
  activate: boolean
  isCurrentRequest?: () => boolean
}): void {
  if (isClientHostedBrowserSourcePage(args.sourcePageId)) {
    openClientHostedUrlBesideBrowserPage(args)
    return
  }
  openUrlInTabBesideBrowserPage(args)
}
