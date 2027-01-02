import type { BrowserWorkspace } from '#shared/browser/workspaces/browser-workspace-types'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { hostSnapshotAffirmsClientHostedPages } from '#shared/remote-runtime/session-graph/host-session-snapshot-authority'
import type { MirroredBrowserTab, WebSessionTabsSyncState } from '../state'
import {
  browserWorkspaceHasRemoteEnvironmentPage,
  browserWorkspaceHasClientHostedEnvironmentPage
} from '../tab-projection/mirrored-browser-tabs'
import { findMergedMirroredBrowserEntry } from '../tab-projection/mirrored-browser-tab-dedupe'
import { browserWorkspaceOwnedByRemovedEnvironment } from '../tab-projection/removed-environment-browser-retirement'

/** This client's own browser tabs that show a page the host lists too, each with the host's tab. */
export function matchBrowserTabsToHostTabs(
  state: WebSessionTabsSyncState,
  currentBrowserTabs: readonly BrowserWorkspace[],
  environmentId: string,
  mirroredBrowserTabs: readonly MirroredBrowserTab[],
  mirroredBrowserWorkspaceIds: ReadonlySet<string>
): Map<string, MirroredBrowserTab> {
  const mirroredEntryByPageId = new Map<string, MirroredBrowserTab>()
  for (const entry of mirroredBrowserTabs) {
    mirroredEntryByPageId.set(entry.page.id, entry)
    mirroredEntryByPageId.set(entry.remotePageId, entry)
  }
  const matches = new Map<string, MirroredBrowserTab>()
  if (mirroredEntryByPageId.size === 0) {
    return matches
  }
  for (const workspace of currentBrowserTabs) {
    if (mirroredBrowserWorkspaceIds.has(workspace.id)) {
      continue
    }
    const matched = findMergedMirroredBrowserEntry(
      state,
      workspace,
      environmentId,
      mirroredEntryByPageId
    )
    if (matched) {
      matches.set(workspace.id, matched)
    }
  }
  return matches
}

/** Whether this browser tab goes: its server was removed, or the host's list proves its page closed. */
export function isBrowserTabGone(
  state: WebSessionTabsSyncState,
  tab: BrowserWorkspace,
  environmentId: string,
  snapshot: RuntimeMobileSessionTabsResult,
  nextRemoteBrowserPageIds: ReadonlySet<string | null>
): boolean {
  if (browserWorkspaceOwnedByRemovedEnvironment(state, tab, environmentId)) {
    return true
  }
  if (
    !browserWorkspaceHasRemoteEnvironmentPage(state, tab, environmentId) ||
    // Desktop guests survive runtime restart. Hold client-hosted rows until worktree publication or the bounded unreconciled flag clears; unpublished empty frames prove no close.
    (!hostSnapshotAffirmsClientHostedPages(snapshot) &&
      browserWorkspaceHasClientHostedEnvironmentPage(state, tab, environmentId))
  ) {
    return false
  }
  // Staged/restored handles predate host proof; absence cannot cull optimistic creates or recovering pages before publication.
  if (
    (state.browserPagesByWorkspace[tab.id] ?? []).some((page) => {
      const handle = state.remoteBrowserPageHandlesByPageId[page.id]
      return handle?.staged === true || handle?.restoredFromSession === true
    })
  ) {
    return false
  }
  return !(state.browserPagesByWorkspace[tab.id] ?? []).some((page) => {
    const handle = state.remoteBrowserPageHandlesByPageId[page.id]
    return (
      handle?.environmentId === environmentId && nextRemoteBrowserPageIds.has(handle.remotePageId)
    )
  })
}
