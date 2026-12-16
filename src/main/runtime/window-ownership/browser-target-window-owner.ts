import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { personWorkspacePartition } from '../../../shared/workspace-session/teammate-homes-session-partition'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { getWorktreeIdFromHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import type { BrowserOwnerWindowTarget } from '../browser/commands/browser-command-contracts'
import type { WindowOwnershipService } from './window-ownership'

export type BrowserTargetWindowOwnerStore = {
  getRepo?(repoId: string): unknown
  getFolderWorkspace?(folderWorkspaceId: string): unknown
}

export type BrowserTargetWindowOwnerRuntime = {
  readonly windowOwnership: Pick<WindowOwnershipService, 'hasNonMainOwners' | 'groups'>
  readonly remoteServerLayouts?: {
    readWorkspace(ws: WorkspaceIdentity): WorkspaceLayout | undefined
    readonly partitions?: { readonly activePureEnvs: ReadonlySet<string> }
  }
  resolveWorkspaceIdentity(worktreeId: string, hostHint?: ExecutionHostId | null): WorkspaceIdentity
  findWorkspaceForBrowserPage(browserPageId: string): WorkspaceIdentity | null
  findWorkspaceForTab(tabId: string): WorkspaceIdentity | null
}

function isKnownStoreWorkspace(
  store: BrowserTargetWindowOwnerStore | null | undefined,
  worktreeId: string
): boolean {
  if (isFloatingWorkspaceId(worktreeId) || personWorkspacePartition(worktreeId)) {
    return true
  }
  if (!store) {
    return false
  }
  const scope = parseWorkspaceKey(worktreeId)
  return scope?.type === 'folder'
    ? Boolean(store.getFolderWorkspace?.(scope.folderWorkspaceId))
    : Boolean(
        store.getRepo?.(
          getRepoIdFromWorktreeId(scope?.type === 'worktree' ? scope.worktreeId : worktreeId)
        )
      )
}

function findRemoteWorkspace(
  runtime: BrowserTargetWindowOwnerRuntime,
  worktreeId: string | undefined,
  match: (layout: WorkspaceLayout) => boolean
): WorkspaceIdentity | null {
  const remote = runtime.remoteServerLayouts
  if (!remote) {
    return null
  }
  for (const envId of worktreeId ? (remote.partitions?.activePureEnvs ?? []) : []) {
    const ws = workspaceIdentityOf(toRuntimeExecutionHostId(envId), worktreeId!)
    const layout = remote.readWorkspace(ws)
    if (layout && match(layout)) {
      return ws
    }
  }
  return runtime.windowOwnership.groups.findNonMainWorkspace((ws) => {
    const layout = remote.readWorkspace(ws)
    return layout !== undefined && match(layout)
  })
}

/** Resolve the window key owning a browser page, anchor tab, or workspace. */
export function resolveBrowserTargetOwnerWindowKey(
  runtime: BrowserTargetWindowOwnerRuntime,
  target: BrowserOwnerWindowTarget,
  store?: BrowserTargetWindowOwnerStore | null
): string | null {
  const { browserPageId: pageId, tabId, worktreeId, hostId } = target
  if (!pageId && !tabId && !worktreeId) {
    return null
  }
  const { windowOwnership } = runtime
  if (!windowOwnership.hasNonMainOwners()) {
    return MAIN_WINDOW_KEY
  }
  const { groups } = windowOwnership
  let direct: WorkspaceIdentity | null = null
  if (worktreeId) {
    const resolved = runtime.resolveWorkspaceIdentity(worktreeId, hostId)
    direct =
      hostId || groups.hasNonMainClaim(resolved) || isKnownStoreWorkspace(store, worktreeId)
        ? resolved
        : (groups.findNonMainWorkspace((ws) => getWorktreeIdFromHostIdentity(ws) === worktreeId) ??
          resolved)
  }
  const preferLookup =
    !direct ||
    (!hostId &&
      (groups.hasNonMainClaim(direct) ||
        groups.findNonMainWorkspace(
          (ws) => ws !== direct && getWorktreeIdFromHostIdentity(ws) === worktreeId
        ) !== null))
  const pick = (
    matchRemote: (layout: WorkspaceLayout) => boolean,
    findLocal: () => WorkspaceIdentity | null
  ) =>
    !preferLookup
      ? direct
      : (findRemoteWorkspace(runtime, worktreeId, matchRemote) ?? findLocal() ?? direct)
  if (pageId) {
    const ws = pick(
      (l) => l.browserTabs?.some((t) => t.id === pageId || t.pageIds?.includes(pageId)) === true,
      () => runtime.findWorkspaceForBrowserPage(pageId)
    )
    if (ws) {
      return groups.ownerOfBrowserPage(ws, pageId)
    }
  }
  if (tabId) {
    const ws = pick(
      (l) => l.tabs.some((t) => t.id === tabId),
      () => runtime.findWorkspaceForTab(tabId)
    )
    if (ws) {
      return groups.ownerOfTab(ws, tabId)
    }
  }
  return direct ? groups.ownerOfTab(direct, undefined) : null
}
