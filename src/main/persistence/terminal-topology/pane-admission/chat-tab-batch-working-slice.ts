// Working-copy helpers for applying multi-step chat-tab batches on per-step slices in O(K + N).

import { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
import { workspaceKeys } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { workspaceMembership } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import {
  cachedSessionRefsForSession,
  memoizedWorkspaceRefs,
  tieWorkspacesWithRefs
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import type { WorkspaceLayoutLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { SessionRefsIndex } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type {
  PartitionHeldLayout,
  WorkspaceHeldLayout
} from '../../loading-store/workspace-sessions/held-layouts'
import type { BatchedChatTabCommand } from './chat-tab-batch-admission'
import { layoutCommandSliceIds } from './layout-command-slice'
import { commandRefs, loadPaneCommandSliceWithRefs } from './pane-admission-slice-load'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export type FastBatchState = {
  hostId: WorkspaceSessionPartitionId
  working: Record<string, unknown>
  clonedMaps: Set<string>
  emptiedFields: Set<string>
  workingViews: Record<string, WorkspaceHeldLayout> | undefined
  batchRefs: SessionRefsIndex
  cachedOrderedKeys: readonly string[] | null
  touchedSliceKeys: Set<string>
  usedFullStep: boolean
  mutated: boolean
  viewsChanged: boolean
}

export function createFastBatchState(
  session: WorkspaceSessionState,
  views: PartitionHeldLayout | undefined,
  sourceRefs: SessionRefsIndex,
  hostId: WorkspaceSessionPartitionId
): FastBatchState {
  return {
    hostId,
    working: { ...session },
    clonedMaps: new Set(),
    emptiedFields: new Set(),
    workingViews: views ? { ...views } : undefined,
    batchRefs: cloneSessionRefsIndex(sourceRefs),
    cachedOrderedKeys: null,
    touchedSliceKeys: new Set(),
    usedFullStep: false,
    mutated: false,
    viewsChanged: false
  }
}

export function asWorkingSession(fast: FastBatchState): WorkspaceSessionState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: live view of working session maps during the batch.
  return fast.working as unknown as WorkspaceSessionState
}

export function resolveFastBatchKeys(fast: FastBatchState): readonly string[] {
  fast.cachedOrderedKeys ??= workspaceKeys(asWorkingSession(fast))
  return fast.cachedOrderedKeys
}

export function cloneSessionRefsIndex(source: SessionRefsIndex): SessionRefsIndex {
  const copy: SessionRefsIndex = new ReverseIndexedMap((value) => value)
  for (const [key, refs] of source.entries()) {
    copy.set(key, refs)
  }
  return copy
}

export function refreshBatchRefsForKeys(
  fast: FastBatchState,
  session: WorkspaceSessionState,
  keys: Iterable<string>
): boolean {
  for (const key of keys) {
    if (workspaceMembership(session, key) === 0) {
      fast.batchRefs.delete(key)
    } else {
      const nextRefs = memoizedWorkspaceRefs(session, key)
      if (!nextRefs) {
        return false
      }
      fast.batchRefs.set(key, nextRefs)
    }
  }
  return true
}

export function applyFullStepToFastBatch(
  fast: FastBatchState,
  nextSession: WorkspaceSessionState,
  stepKeys: Iterable<string>,
  writtenWorkspaces: Set<string>,
  appliedWorkspaces: ReadonlySet<string> | undefined
): boolean {
  for (const key of stepKeys) {
    writtenWorkspaces.add(key)
    fast.touchedSliceKeys.add(key)
  }
  fast.working = { ...nextSession }
  fast.clonedMaps.clear()
  fast.emptiedFields.clear()
  fast.cachedOrderedKeys = null
  fast.usedFullStep = true
  fast.mutated = true
  if (appliedWorkspaces && refreshBatchRefsForKeys(fast, nextSession, appliedWorkspaces)) {
    return true
  }
  const rebuilt = cachedSessionRefsForSession(nextSession, fast.hostId)
  if (!rebuilt) {
    return false
  }
  fast.batchRefs = cloneSessionRefsIndex(rebuilt.refs)
  return true
}

export function commitSliceResultToFastBatch(
  fast: FastBatchState,
  sliceSession: WorkspaceSessionState,
  sliceKeys: ReadonlySet<string>,
  prevMembership: ReadonlyMap<string, number>,
  appliedSession: WorkspaceSessionState | null,
  appliedViews: PartitionHeldLayout | undefined,
  appliedWorkspaces: ReadonlySet<string> | undefined,
  stepWorktreeId: string,
  writtenWorkspaces: Set<string>
): boolean {
  let ok = true
  if (appliedSession) {
    mergeSliceDeltaIntoWorking(
      fast.working,
      fast.clonedMaps,
      fast.emptiedFields,
      sliceSession,
      appliedSession
    )
    fast.mutated = true
    const updatedSession = asWorkingSession(fast)
    for (const key of sliceKeys) {
      fast.touchedSliceKeys.add(key)
      if (workspaceMembership(updatedSession, key) !== prevMembership.get(key)) {
        fast.cachedOrderedKeys = null
      }
    }
    for (const key of appliedWorkspaces ?? [stepWorktreeId]) {
      writtenWorkspaces.add(key)
      fast.touchedSliceKeys.add(key)
    }
    ok = refreshBatchRefsForKeys(fast, updatedSession, sliceKeys)
  }
  if (ok && fast.workingViews && appliedViews !== undefined) {
    for (const key of sliceKeys) {
      if (Object.hasOwn(appliedViews, key)) {
        fast.workingViews[key] = appliedViews[key]!
      } else {
        delete fast.workingViews[key]
      }
    }
    fast.viewsChanged = true
  }
  return ok
}

export function mergeSliceDeltaIntoWorking(
  working: Record<string, unknown>,
  clonedMaps: Set<string>,
  emptiedFields: Set<string>,
  beforeSlice: WorkspaceSessionState,
  afterSlice: WorkspaceSessionState
): void {
  const beforeRec: Record<string, unknown> = beforeSlice
  const afterRec: Record<string, unknown> = afterSlice
  for (const field of new Set([...Object.keys(beforeRec), ...Object.keys(afterRec)])) {
    const prevVal = beforeRec[field]
    const nextVal = afterRec[field]
    if (prevVal === nextVal) {
      continue
    }
    if (isRecord(prevVal) || isRecord(nextVal)) {
      let target: Record<string, unknown>
      if (clonedMaps.has(field)) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: clonedMaps only tracks record fields.
        target = working[field] as Record<string, unknown>
      } else {
        const existing = working[field]
        target = isRecord(existing) ? { ...existing } : {}
        working[field] = target
        clonedMaps.add(field)
      }
      if (isRecord(prevVal)) {
        for (const key of Object.keys(prevVal)) {
          if (!isRecord(nextVal) || !Object.hasOwn(nextVal, key)) {
            delete target[key]
          }
        }
      }
      if (isRecord(nextVal)) {
        for (const key of Object.keys(nextVal)) {
          if (!isRecord(prevVal) || prevVal[key] !== nextVal[key]) {
            target[key] = nextVal[key]
          }
        }
      } else if (nextVal === undefined) {
        emptiedFields.add(field)
      }
    } else if (nextVal === undefined) {
      delete working[field]
    } else {
      working[field] = nextVal
    }
  }
}

export function pickViewsForKeys(
  views: PartitionHeldLayout | undefined,
  keys: Iterable<string>
): PartitionHeldLayout | undefined {
  if (!views) {
    return undefined
  }
  const slice: Record<string, WorkspaceHeldLayout> = {}
  for (const key of keys) {
    if (Object.hasOwn(views, key)) {
      slice[key] = views[key]!
    }
  }
  return slice
}

export function resolveCommandSlice(
  hostId: WorkspaceSessionPartitionId,
  fast: FastBatchState,
  liveSession: WorkspaceSessionState,
  command: BatchedChatTabCommand,
  stepWorktreeId: string,
  initialSlice: { slice: WorkspaceSessionState; tied: ReadonlySet<string> },
  context: WorkspaceLayoutLoadContext
): { sliceSession: WorkspaceSessionState; sliceKeys: Set<string> } | null {
  const cmdIds = layoutCommandSliceIds(command)
  if (!cmdIds) {
    return null
  }
  const resolveKeys = () => resolveFastBatchKeys(fast)
  const cmdTied = tieWorkspacesWithRefs(
    fast.batchRefs,
    resolveKeys,
    [command.workspace],
    commandRefs(liveSession, cmdIds)
  )
  if (!cmdTied) {
    return null
  }
  const needsReslice =
    cmdTied.tied.size > initialSlice.tied.size ||
    [...cmdTied.tied].some((key) => !initialSlice.tied.has(key))
  if (!needsReslice) {
    return {
      sliceSession: initialSlice.slice,
      sliceKeys: new Set<string>([...initialSlice.tied, stepWorktreeId])
    }
  }
  const union = loadPaneCommandSliceWithRefs(
    hostId,
    liveSession,
    cmdIds,
    fast.batchRefs,
    resolveKeys,
    context
  )
  return union
    ? { sliceSession: union.slice, sliceKeys: new Set<string>([...union.tied, command.workspace]) }
    : null
}

export function finalizeWorkingSession(
  working: Record<string, unknown>,
  emptiedFields: Set<string>,
  clonedMaps?: Set<string>
): WorkspaceSessionState {
  for (const field of emptiedFields) {
    const value = working[field]
    if (isRecord(value) && Object.keys(value).length === 0) {
      delete working[field]
      clonedMaps?.delete(field)
    }
  }
  emptiedFields.clear()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: working starts as `{ ...session }` and only receives WorkspaceSessionState field deltas.
  return working as unknown as WorkspaceSessionState
}

/** Freeze a detached snapshot of `fast.working` before passing it outside the batch (e.g. global refs cache). */
export function snapshotWorkingSession(fast: FastBatchState): WorkspaceSessionState {
  const snapshot = finalizeWorkingSession(fast.working, fast.emptiedFields, fast.clonedMaps)
  fast.working = { ...snapshot }
  fast.clonedMaps.clear()
  return snapshot
}
