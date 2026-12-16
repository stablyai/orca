import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { getWorktreeIdFromHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import type { BrowserOwnerWindowTarget } from '../browser/commands/browser-command-contracts'
import type { WindowOwnershipService } from './window-ownership'

export type BrowserTargetWindowOwnerRuntime = {
  readonly windowOwnership: Pick<
    WindowOwnershipService,
    'hasNonMainOwners' | 'claimsSnapshot' | 'groups'
  >
  readonly remoteServerLayouts?: {
    readWorkspace(ws: WorkspaceIdentity): WorkspaceLayout | undefined
  }
  resolveWorkspaceIdentity(worktreeId: string, hostHint?: ExecutionHostId | null): WorkspaceIdentity
  findWorkspaceForBrowserPage(browserPageId: string): WorkspaceIdentity | null
  findWorkspaceForTab(tabId: string): WorkspaceIdentity | null
}

function findNonMainRemoteWorkspace(
  runtime: BrowserTargetWindowOwnerRuntime,
  predicate: (ws: WorkspaceIdentity, layout: WorkspaceLayout | undefined) => boolean
): WorkspaceIdentity | null {
  const snapshot = runtime.windowOwnership.claimsSnapshot()
  const keys = new Set([
    ...Object.keys(snapshot.ownerByWorkspace),
    ...Object.keys(snapshot.splitByWorkspace ?? {})
  ])
  for (const key of keys) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ownership snapshot keys are WorkspaceIdentity branded strings.
    const ws = key as WorkspaceIdentity
    if (predicate(ws, runtime.remoteServerLayouts?.readWorkspace(ws))) {
      return ws
    }
  }
  return null
}

function resolveWorkspaceWithRemoteFallback(
  runtime: BrowserTargetWindowOwnerRuntime,
  worktreeId: string,
  hostId: ExecutionHostId | undefined,
  hasKnownSessionHost?: (worktreeId: string) => boolean
): WorkspaceIdentity {
  const resolved = runtime.resolveWorkspaceIdentity(worktreeId, hostId)
  if (hostId || hasKnownSessionHost?.(worktreeId)) {
    return resolved
  }
  const snapshot = runtime.windowOwnership.claimsSnapshot()
  if (snapshot.ownerByWorkspace[resolved] || snapshot.splitByWorkspace?.[resolved]) {
    return resolved
  }
  // Pure-client paired-server workspaces aren't in local store.getRepos(); match sparse non-main claims.
  return (
    findNonMainRemoteWorkspace(runtime, (ws) => getWorktreeIdFromHostIdentity(ws) === worktreeId) ??
    resolved
  )
}

/** Resolve the window key owning a browser page, anchor tab, or workspace. */
export function resolveBrowserTargetOwnerWindowKey(
  runtime: BrowserTargetWindowOwnerRuntime,
  target: BrowserOwnerWindowTarget,
  hasKnownSessionHost?: (worktreeId: string) => boolean
): string | null {
  if (!target.browserPageId && !target.tabId && !target.worktreeId) {
    return null
  }
  if (!runtime.windowOwnership.hasNonMainOwners()) {
    return MAIN_WINDOW_KEY
  }
  const { browserPageId: pageId, tabId, worktreeId, hostId } = target
  const resolveWs = () =>
    worktreeId
      ? resolveWorkspaceWithRemoteFallback(runtime, worktreeId, hostId, hasKnownSessionHost)
      : null
  if (pageId) {
    const ws =
      resolveWs() ??
      runtime.findWorkspaceForBrowserPage(pageId) ??
      findNonMainRemoteWorkspace(
        runtime,
        (_ws, layout) =>
          layout?.browserTabs?.some(
            (tab) => tab.id === pageId || tab.pageIds?.includes(pageId) === true
          ) === true
      )
    if (ws) {
      return runtime.windowOwnership.groups.ownerOfBrowserPage(ws, pageId)
    }
  }
  if (tabId) {
    const ws =
      resolveWs() ??
      runtime.findWorkspaceForTab(tabId) ??
      findNonMainRemoteWorkspace(
        runtime,
        (_ws, layout) => layout?.tabs.some((tab) => tab.id === tabId) === true
      )
    if (ws) {
      return runtime.windowOwnership.groups.ownerOfTab(ws, tabId)
    }
  }
  const ws = resolveWs()
  return ws ? runtime.windowOwnership.groups.ownerOfTab(ws, undefined) : null
}
