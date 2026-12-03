// Bounded LRU cache of tied command slices per (hostId, workspace), invalidated when any tied record, held view, or share ref changes.

import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { resolveWorktreeId } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-records'
import {
  loadedShareRefs,
  WORKSPACE_FIELDS
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import {
  buildFreshSessionRefsForSession,
  cachedSessionRefsForSession,
  loadTiedSlice,
  tieWorkspaces
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import type {
  LoadedWorkspaceLayout,
  WorkspaceLayoutLoadContext
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { paneKeyOf } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  verifyCachedCommandSlice,
  verifyCachedSessionRefsIndex
} from './sliced-command-load-oracle'

const MAX_CACHED_COMMAND_SLICES = 16
const ABSENT = Symbol('absent')

const SLICE_AUX_FIELDS = [
  'activeFileIdByWorktree',
  'activeBrowserTabIdByWorktree',
  'activeTabTypeByWorktree',
  'lastVisitedAtByWorktreeId',
  'defaultTerminalTabsAppliedByWorktreeId',
  'clientHostedBrowserPagesByWorktree'
] as const satisfies readonly (keyof WorkspaceSessionState)[]

type CachedCommandSlice = {
  hostId: ExecutionHostId
  workspace: string
  keys: readonly string[]
  tied: ReadonlySet<string>
  worktreeIds: ReadonlySet<string>
  loadedRefs: readonly string[]
  inputs: readonly unknown[]
  loaded: LoadedWorkspaceLayout
  slice: WorkspaceSessionState
}

const cachedSlices = new Map<string, CachedCommandSlice>()
const savedBeforeByLoaded = new WeakMap<LoadedWorkspaceLayout, WorkspaceSessionState>()

/** Clear cached command slices (for tests exercising cold-cache paths). */
export function clearCachedCommandSlices(): void {
  cachedSlices.clear()
}

/** Reuse the serialized pre-command slice when a cached LoadedWorkspaceLayout is read repeatedly. */
export function savedSliceBefore(loaded: LoadedWorkspaceLayout): WorkspaceSessionState {
  let saved = savedBeforeByLoaded.get(loaded)
  if (!saved) {
    saved = saveWorkspaceLayout(loaded)
    savedBeforeByLoaded.set(loaded, saved)
  }
  return saved
}

function ownOrAbsent(record: Record<string, unknown> | undefined, key: string): unknown {
  return record && Object.hasOwn(record, key) ? record[key] : ABSENT
}

function collectSliceInputs(
  session: WorkspaceSessionState,
  workspace: string,
  keys: readonly string[],
  worktreeIds: ReadonlySet<string>,
  context: WorkspaceLayoutLoadContext
): unknown[] {
  const inputs: unknown[] = [
    resolveWorktreeId({ session, key: workspace }),
    session.activeRepoId,
    session.activeWorkspaceKey,
    session.activeWorkspaceExecutionHostId,
    session.activeWorktreeId,
    session.activeTabId,
    session.closedTerminalTabTombstonesByTabId,
    session.closedTerminalPanesByPaneKey
  ]
  const revisions = session.terminalTopologyRevisionByRepoId
  if (revisions) {
    const repoIds = new Set<string>()
    for (const worktreeId of worktreeIds) {
      repoIds.add(getRepoIdFromWorktreeId(worktreeId))
    }
    for (const repoId of repoIds) {
      inputs.push(repoId, ownOrAbsent(revisions, repoId))
    }
  } else {
    inputs.push(ABSENT)
  }
  for (const key of keys) {
    for (const field of WORKSPACE_FIELDS) {
      inputs.push(ownOrAbsent(session[field], key))
    }
    inputs.push(
      ownOrAbsent(session.activeGroupIdByWorktree, key),
      ownOrAbsent(session.activeTabIdByWorktree, key)
    )
    for (const field of SLICE_AUX_FIELDS) {
      inputs.push(ownOrAbsent(session[field], key))
    }
    inputs.push(context.editorViewsOf?.(key), context.emptyGroupsOf?.(key))
    for (const row of session.tabsByWorktree?.[key] ?? []) {
      const layout = session.terminalLayoutsByTabId?.[row.id]
      inputs.push(row.id, layout, ownOrAbsent(session.remoteSessionIdsByTabId, row.id))
      for (const leafId of collectLayoutLeafIdsInOrder(layout?.root ?? null)) {
        const paneKey = paneKeyOf(row.id, leafId)
        inputs.push(
          ownOrAbsent(session.sleepingAgentSessionsByPaneKey, paneKey),
          ownOrAbsent(session.terminalPtyIncarnationsByPaneKey, paneKey)
        )
      }
    }
  }
  return inputs
}

function sameInputs(left: readonly unknown[], right: readonly unknown[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

const cacheKeyOf = (hostId: ExecutionHostId, workspace: string): string => `${hostId}\0${workspace}`

export function canCacheCommandSlice(context: WorkspaceLayoutLoadContext): boolean {
  return (
    ORCA_LAYOUT_OWNER_IS_MAIN &&
    !context.ptyGenerationOf &&
    (context.emptyGroupKeys?.().length ?? 0) === 0
  )
}

export function lookupCachedCommandSlice(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  workspace: string,
  context: WorkspaceLayoutLoadContext,
  refs: readonly string[]
): { loaded: LoadedWorkspaceLayout; slice: WorkspaceSessionState } | null {
  const cacheKey = cacheKeyOf(hostId, workspace)
  const entry = cachedSlices.get(cacheKey)
  if (!entry) {
    return null
  }
  const single = cachedSessionRefsForSession(session)
  if (!single) {
    cachedSlices.delete(cacheKey)
    return null
  }
  if (single.refs.has(workspace) !== entry.tied.has(workspace)) {
    return null
  }
  for (const ref of refs) {
    for (const sharer of single.refs.keysFor(ref)) {
      if (!entry.tied.has(sharer)) {
        return null
      }
    }
  }
  for (const key of entry.keys) {
    const held = single.refs.get(key)
    if (!held) {
      return null
    }
    for (const ref of held) {
      for (const sharer of single.refs.keysFor(ref)) {
        if (!entry.tied.has(sharer)) {
          return null
        }
      }
    }
  }
  for (const ref of entry.loadedRefs) {
    for (const sharer of single.refs.keysFor(ref)) {
      if (!entry.tied.has(sharer)) {
        return null
      }
    }
  }
  if (entry.keys.length > 1) {
    const ordered = single.keys().filter((key) => entry.tied.has(key))
    if (
      ordered.length !== entry.keys.length ||
      ordered.some((key, index) => key !== entry.keys[index])
    ) {
      return null
    }
  }
  if (
    !sameInputs(
      entry.inputs,
      collectSliceInputs(session, workspace, entry.keys, entry.worktreeIds, context)
    )
  ) {
    return null
  }
  cachedSlices.delete(cacheKey)
  cachedSlices.set(cacheKey, entry)
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyCachedSessionRefsIndex(session, single.refs, () =>
      buildFreshSessionRefsForSession(session)
    )
    verifyCachedCommandSlice(
      `host=${hostId} workspace=${workspace}`,
      { loaded: entry.loaded, slice: entry.slice },
      () => {
        const freshTied = tieWorkspaces([session], [workspace], refs)
        return freshTied && loadTiedSlice(hostId, session, freshTied, context)
      }
    )
  }
  return { loaded: entry.loaded, slice: entry.slice }
}

export function storeCachedCommandSlice(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  workspace: string,
  keys: readonly string[],
  tied: ReadonlySet<string>,
  worktreeIds: ReadonlySet<string>,
  context: WorkspaceLayoutLoadContext,
  result: { loaded: LoadedWorkspaceLayout; slice: WorkspaceSessionState }
): void {
  const loadedRefs: string[] = []
  for (const key of keys) {
    const ws = result.loaded.layout.workspaces[key]
    if (ws) {
      loadedRefs.push(...loadedShareRefs(ws))
    }
  }
  const cacheKey = cacheKeyOf(hostId, workspace)
  cachedSlices.delete(cacheKey)
  if (cachedSlices.size >= MAX_CACHED_COMMAND_SLICES) {
    const oldest = cachedSlices.keys().next().value
    if (oldest !== undefined) {
      cachedSlices.delete(oldest)
    }
  }
  cachedSlices.set(cacheKey, {
    hostId,
    workspace,
    keys,
    tied,
    worktreeIds,
    loadedRefs,
    inputs: collectSliceInputs(session, workspace, keys, worktreeIds, context),
    loaded: result.loaded,
    slice: result.slice
  })
}
