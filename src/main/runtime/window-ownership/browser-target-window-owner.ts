import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '#shared/window-ownership/window-claims'
import { personWorkspacePartition } from '#shared/workspace-session/teammate-homes-session-partition'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { WorkspaceLayout } from '#shared/workspace-layout/workspace-layout-model'
import type { BrowserOwnerWindowTarget } from '../browser/commands/browser-command-contracts'
import type { SessionTabListsPart } from '../session-tabs/publication/session-tab-lists-part'
import type { WorkspaceLayouts } from '../workspace-layout/workspace-layouts-contract'
import type { WorkspaceLookups } from '../workspaces/catalog/workspace-lookups-contract'
import type { WindowOwnershipService } from './window-ownership'

type BrowserTargetWindowOwnerStore = {
  getRepo(repoId: string): unknown
  getFolderWorkspace(folderWorkspaceId: string): unknown
}

type OwnershipRef = Pick<WindowOwnershipService, 'hasNonMainOwners' | 'onStateChanged' | 'groups'>

type BrowserTargetWindowOwnerRuntime = {
  readonly parts: {
    readonly catalog: Pick<WorkspaceLookups, 'resolveWorkspaceIdentity'>
    readonly layout: Pick<WorkspaceLayouts, 'remoteServerLayouts' | 'workspaceLayoutReads'>
    readonly tabs: Pick<SessionTabListsPart, 'findWorkspaceForBrowserPage' | 'findWorkspaceForTab'>
    readonly window: { readonly windowOwnership: OwnershipRef }
  }
}

type NonMainCache = { index: Map<string, WorkspaceIdentity[]> | null }
const nonMainIndexByOwnership = new WeakMap<OwnershipRef, NonMainCache>()

function nonMainClaimsForWorktree(ownership: OwnershipRef, worktreeId: string) {
  let cache = nonMainIndexByOwnership.get(ownership)
  if (!cache) {
    const entry: NonMainCache = { index: null }
    ownership.onStateChanged(() => void (entry.index = null))
    nonMainIndexByOwnership.set(ownership, (cache = entry))
  }
  if (!cache.index) {
    const index = new Map<string, WorkspaceIdentity[]>()
    for (const keys of ownership.groups.nonMainWorkspaceKeySets()) {
      for (const ws of keys) {
        const key = getWorktreeIdFromHostIdentity(ws)
        const list = index.get(key) ?? []
        if (!list.includes(ws)) {
          list.push(ws)
          index.set(key, list)
        }
      }
    }
    cache.index = index
  }
  return cache.index.get(worktreeId) ?? []
}

function isKnownStoreWorkspace(
  store: BrowserTargetWindowOwnerStore | null | undefined,
  wt: string
) {
  if (isFloatingWorkspaceId(wt) || personWorkspacePartition(wt)) {
    return true
  }
  const scope = store ? parseWorkspaceKey(wt) : null
  return Boolean(
    store &&
    (scope?.type === 'folder'
      ? store.getFolderWorkspace(scope.folderWorkspaceId)
      : store.getRepo(getRepoIdFromWorktreeId(scope?.type === 'worktree' ? scope.worktreeId : wt)))
  )
}

function readHostLayout(runtime: BrowserTargetWindowOwnerRuntime, ws: WorkspaceIdentity) {
  const { remoteServerLayouts, workspaceLayoutReads } = runtime.parts.layout
  const remote = remoteServerLayouts.readWorkspace(ws)
  if (remote) {
    return remote
  }
  const hostId = getExecutionHostIdFromWorktreeHostIdentity(ws)
  const wt = getWorktreeIdFromHostIdentity(ws)
  if (!hostId) {
    return undefined
  }
  const partition = workspaceLayoutReads.readPartition(personWorkspacePartition(wt) ?? hostId)
  return partition?.layout.workspaces[wt]
}

function matchTwinWorkspace(
  runtime: BrowserTargetWindowOwnerRuntime,
  direct: WorkspaceIdentity,
  worktreeId: string,
  nonMainForWt: readonly WorkspaceIdentity[],
  match: (layout: WorkspaceLayout) => boolean
): WorkspaceIdentity | null {
  const remote = runtime.parts.layout.remoteServerLayouts
  for (const ws of nonMainForWt) {
    const layout = ws !== direct ? readHostLayout(runtime, ws) : undefined
    if (layout && match(layout)) {
      return ws
    }
  }
  if (!runtime.parts.window.windowOwnership.groups.hasNonMainClaim(direct)) {
    return null
  }
  for (const envId of remote.partitions.activePureEnvs) {
    const ws = workspaceIdentityOf(toRuntimeExecutionHostId(envId), worktreeId)
    const layout = ws !== direct ? remote.readWorkspace(ws) : undefined
    if (layout && match(layout)) {
      return ws
    }
  }
  return null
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
  const { windowOwnership } = runtime.parts.window
  if (!windowOwnership.hasNonMainOwners()) {
    const gone =
      target.onlyListed && pageId && !runtime.parts.tabs.findWorkspaceForBrowserPage(pageId)
    return gone ? null : MAIN_WINDOW_KEY
  }
  const { groups } = windowOwnership
  const nonMainForWt = worktreeId ? nonMainClaimsForWorktree(windowOwnership, worktreeId) : []
  const resolved = worktreeId
    ? runtime.parts.catalog.resolveWorkspaceIdentity(worktreeId, hostId)
    : null
  const direct =
    resolved && worktreeId
      ? hostId || groups.hasNonMainClaim(resolved) || isKnownStoreWorkspace(store, worktreeId)
        ? resolved
        : (nonMainForWt[0] ?? resolved)
      : null
  const resolveScoped = (
    match: (layout: WorkspaceLayout) => boolean,
    findUnscoped: () => WorkspaceIdentity | null
  ): WorkspaceIdentity | null => {
    if (direct && worktreeId) {
      return hostId
        ? direct
        : (matchTwinWorkspace(runtime, direct, worktreeId, nonMainForWt, match) ?? direct)
    }
    const remote = runtime.parts.layout.remoteServerLayouts
    for (const keys of groups.nonMainWorkspaceKeySets()) {
      for (const ws of keys) {
        const layout = remote.readWorkspace(ws)
        if (layout && match(layout)) {
          return ws
        }
      }
    }
    return findUnscoped()
  }
  if (pageId) {
    const ws = resolveScoped(
      (l) => l.browserTabs?.some((t) => t.id === pageId || t.pageIds?.includes(pageId)) === true,
      () => runtime.parts.tabs.findWorkspaceForBrowserPage(pageId)
    )
    if (ws) {
      return groups.ownerOfBrowserPage(ws, pageId)
    }
  }
  if (tabId) {
    const ws = resolveScoped(
      (l) => l.tabs.some((t) => t.id === tabId),
      () => runtime.parts.tabs.findWorkspaceForTab(tabId)
    )
    if (ws) {
      return groups.ownerOfTab(ws, tabId)
    }
  }
  return direct ? groups.ownerOfTab(direct, undefined) : null
}
