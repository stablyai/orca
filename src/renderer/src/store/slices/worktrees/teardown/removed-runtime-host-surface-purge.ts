import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getPtyExecutionHost } from '../../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../../../shared/workspace/identity/workspace-scope'
import { hostWorktreeTarget } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  getOpenFileExecutionHostId,
  hasOpenFileExecutionHostEvidence
} from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { getBrowserPageRemoteOwnerEnvironmentId } from '@/runtime/browser/ownership/remote-browser-tab-ownership'
import { isRemovedRuntimeHostId } from '../../../host-catalog/removed-runtime-host-rows'
import { collectPtyIdsForTab } from '../../../terminals/retirement/terminal-tab-retirement'
import { mergeEditorBufferKeepRequests } from '../../editor/buffers/editor-buffer-kept'
import type { AppState } from '../../../types'
import { buildHostTwinPurgeState } from './host-twin-worktree-purge'
import { workspacePublishingHosts } from './host-twin-purge-scopes'
import type { WorktreePurgeTarget } from './worktree-purge-target'
import { buildWorktreePurgeState } from './worktree-purge-state'

function addWorkspaceForHost(
  map: Map<ExecutionHostId, Set<string>>,
  hostId: ExecutionHostId,
  workspaceId: string
): void {
  const existing = map.get(hostId)
  if (existing) {
    existing.add(workspaceId)
  } else {
    map.set(hostId, new Set([workspaceId]))
  }
}

/** Workspaces still holding surfaces positively attributed to any removed runtime host. */
function collectRemovedHostSurfaceWorkspaces(
  state: AppState,
  removed: ReadonlySet<string>
): Map<ExecutionHostId, Set<string>> {
  const byHost = new Map<ExecutionHostId, Set<string>>()
  const recordRemoved = (workspaceId: string, hostId: string | null | undefined): void => {
    if (!isRemovedRuntimeHostId(hostId, removed)) {
      return
    }
    const parsed = parseExecutionHostId(hostId)
    if (parsed) {
      addWorkspaceForHost(byHost, parsed.id, workspaceId)
    }
  }
  for (const [workspaceId, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree ?? {})) {
    for (const tab of tabs) {
      recordRemoved(workspaceId, tab.executionHostId)
    }
  }
  for (const [workspaceId, tabs] of ownWorkspaceEntries(state.tabsByWorktree ?? {})) {
    for (const tab of tabs) {
      for (const ptyId of collectPtyIdsForTab(state, tab.id, tab.ptyId)) {
        recordRemoved(workspaceId, getPtyExecutionHost(ptyId))
      }
    }
  }
  for (const [workspaceId, workspaces] of ownWorkspaceEntries(state.browserTabsByWorktree ?? {})) {
    for (const workspace of workspaces) {
      for (const page of state.browserPagesByWorkspace?.[workspace.id] ?? []) {
        const envId = getBrowserPageRemoteOwnerEnvironmentId(state, page)
        if (envId && removed.has(envId)) {
          addWorkspaceForHost(byHost, toRuntimeExecutionHostId(envId), workspaceId)
        }
      }
    }
  }
  for (const file of state.openFiles ?? []) {
    if (hasOpenFileExecutionHostEvidence(file)) {
      recordRemoved(file.worktreeId, getOpenFileExecutionHostId(file))
    }
  }
  for (const [key, hostId] of Object.entries(state.contestedPrimaryHostBySessionKey ?? {})) {
    recordRemoved(normalizeWorkspaceSessionKeyToWorkspaceId(key), hostId)
  }
  return byHost
}

/** Drop inactive activeTabIdByWorktree entries pointing to non-terminal tabs this purge removed. */
function clearRemovedActiveTabIds(
  initialState: AppState,
  patch: Partial<AppState>
): Partial<AppState> {
  const activeTabIds = patch.activeTabIdByWorktree ?? initialState.activeTabIdByWorktree
  const nextUnified = patch.unifiedTabsByWorktree ?? initialState.unifiedTabsByWorktree
  const nextTabs = patch.tabsByWorktree ?? initialState.tabsByWorktree
  let updated: Record<string, string | null> | null = null
  for (const [workspaceId, activeTabId] of Object.entries(activeTabIds)) {
    if (!activeTabId) {
      continue
    }
    const stillExists =
      (nextTabs[workspaceId] ?? []).some((tab) => tab.id === activeTabId) ||
      (nextUnified[workspaceId] ?? []).some((tab) => tab.id === activeTabId)
    if (stillExists) {
      continue
    }
    const existedBefore =
      (initialState.tabsByWorktree[workspaceId] ?? []).some((tab) => tab.id === activeTabId) ||
      (initialState.unifiedTabsByWorktree[workspaceId] ?? []).some((tab) => tab.id === activeTabId)
    if (!existedBefore) {
      continue
    }
    updated ??= { ...activeTabIds }
    delete updated[workspaceId]
  }
  return updated ? { ...patch, activeTabIdByWorktree: updated } : patch
}

/** Purges removed catalog/session targets plus remaining removed-host surfaces across kept workspaces. */
export function purgeRemovedRuntimeTargets(
  state: AppState,
  targets: readonly WorktreePurgeTarget[],
  removed: ReadonlySet<string>,
  changedPaneKeys?: Set<string>
): { patch: Partial<AppState>; changed: boolean } {
  let patch: Partial<AppState> =
    targets.length > 0
      ? buildWorktreePurgeState(
          state,
          targets.map((target) =>
            target.hostId ? hostWorktreeTarget({ id: target.id, hostId: target.hostId }) : target.id
          ),
          changedPaneKeys
        )
      : {}
  let changed = targets.length > 0
  const surfaceWorkspacesByHost = collectRemovedHostSurfaceWorkspaces(
    { ...state, ...patch },
    removed
  )
  for (const [hostId, workspaceIds] of surfaceWorkspacesByHost) {
    const twinHostIds = new Map<string, ExecutionHostId[]>()
    for (const workspaceId of workspaceIds) {
      const survivors = workspacePublishingHosts(state, workspaceId).filter(
        (candidate) => !isRemovedRuntimeHostId(candidate, removed)
      )
      twinHostIds.set(workspaceId, survivors)
    }
    const twinPatch = buildHostTwinPurgeState(
      { ...state, ...patch },
      hostId,
      twinHostIds,
      changedPaneKeys
    )
    patch = {
      ...patch,
      ...twinPatch,
      editorBufferKeepRequest: mergeEditorBufferKeepRequests(
        patch.editorBufferKeepRequest,
        twinPatch.editorBufferKeepRequest
      )
    }
    changed = true
  }
  if (changed) {
    patch = clearRemovedActiveTabIds(state, patch)
  }
  return { patch, changed }
}
