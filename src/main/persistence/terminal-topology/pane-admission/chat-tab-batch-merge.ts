// Shared types and single-pass disjoint-slice merge helpers for batched chat-tab layout commits.

import { randomUUID } from 'node:crypto'
import type {
  CommandOf,
  LayoutRefusalCode
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type {
  WorkspaceLayout,
  WorkspaceLayoutModel
} from '../../../../shared/workspace-layout/workspace-layout-model'
import type { LoadedWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { cachedSessionRefsForSession } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { wasFoldedRowAdopted } from '../../../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { noteSlicedSessionPatch } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { patchSlicedSession } from './pane-admission-change'
import type { PaneCommandIds } from './pane-admission-slice-load'
import { oracleMintId, oracleMintLeafId, oracleNow } from './sliced-command-load-oracle'

export type BatchedChatTabCommand =
  | (CommandOf<'openAgentSessionTab'> & { tabId: string })
  | (CommandOf<'closeTabs'> & { tabIds: [string] })

export type BatchedChatTabRefusal = {
  worktreeId: string
  type: BatchedChatTabCommand['type']
  code: LayoutRefusalCode
}

export type BatchedChatTabStep = {
  worktreeId: string
  /** Initial tab/group ids this step may reference so slice loading ties any colliding workspace. */
  initialIds: PaneCommandIds
  /** Compute the next command against the workspace's live layout, or null when nothing needs changing. */
  nextCommand: (
    workspace: WorkspaceLayout | undefined,
    activeGroupId: string | undefined,
    session: WorkspaceSessionState
  ) => BatchedChatTabCommand | null
  /** Re-verify a close target still matches the intended session before removing it. */
  admitClose?: (
    session: WorkspaceSessionState,
    command: CommandOf<'closeTabs'> & { tabIds: [string] }
  ) => boolean
  /** Re-evaluate once after a closeTabs step (used when replacing a reopened chat tab id). */
  reopenAfterClose?: boolean
}

export type BatchSliceEntry = {
  keys: Set<string>
  slice: WorkspaceSessionState
  loaded: LoadedWorkspaceLayout
  layout: WorkspaceLayoutModel
  changed: boolean
  tiedTabIds: Set<string>
  tiedGroupIds: Set<string>
}

export function batchedCommandIds(command: BatchedChatTabCommand): {
  tabIds: string[]
  groupIds: string[]
} {
  if (command.type === 'closeTabs') {
    return { tabIds: [...command.tabIds], groupIds: [] }
  }
  const tabIds = command.afterTabId ? [command.tabId, command.afterTabId] : [command.tabId]
  const groupIds = [
    command.groupId,
    command.split?.besideGroupId,
    command.split?.besideLastGroupId
  ].filter((id): id is string => id !== undefined)
  return { tabIds, groupIds }
}

export function batchedCommandContext() {
  const testing = import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test'
  return {
    mintId: testing ? oracleMintId : randomUUID,
    mintLeafId: testing ? oracleMintLeafId : randomUUID,
    now: testing ? oracleNow : Date.now,
    droppedLeafReason: 'live-edit' as const
  }
}

export function heldOutsideSlice(
  session: WorkspaceSessionState,
  entry: BatchSliceEntry,
  ref: string
): boolean {
  const cached = cachedSessionRefsForSession(session)
  if (!cached) {
    return true
  }
  for (const sharer of cached.refs.keysFor(ref)) {
    if (!entry.keys.has(sharer)) {
      return true
    }
  }
  return false
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function mergeDisjointSlices(
  base: WorkspaceSessionState,
  entries: readonly BatchSliceEntry[]
): {
  session: WorkspaceSessionState
  flushedKeys: string[]
  canDirectProject: boolean
  committedWorkspaces: Map<string, WorkspaceLayout>
} {
  let merged = base
  let mergedFields: Record<string, unknown> | null = null
  const clonedMaps = new Set<string>()
  const potentiallyEmptied = new Set<string>()
  const flushedKeySet = new Set<string>()
  const committedWorkspaces = new Map<string, WorkspaceLayout>()
  let canDirectProject = true

  const materializeMerged = (): WorkspaceSessionState => {
    if (!mergedFields) {
      return merged
    }
    for (const field of potentiallyEmptied) {
      const value = mergedFields[field]
      if (isRecord(value) && Object.keys(value).length === 0) {
        delete mergedFields[field]
      }
    }
    potentiallyEmptied.clear()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every field is base's own or patched from saved WorkspaceSessionState records.
    merged = mergedFields as unknown as WorkspaceSessionState
    mergedFields = null
    clonedMaps.clear()
    return merged
  }

  for (const entry of entries) {
    if (!entry.changed) {
      continue
    }
    const beforeSaved = saveWorkspaceLayout(entry.loaded)
    const afterSaved = saveWorkspaceLayout({ ...entry.loaded, layout: entry.layout })
    const patchedSlice = patchSlicedSession(entry.slice, beforeSaved, afterSaved)
    if (patchedSlice === entry.slice) {
      continue
    }
    const entryKeys = [...new Set([...entry.keys, ...Object.keys(entry.layout.workspaces)])]
    if (wasFoldedRowAdopted(patchedSlice)) {
      canDirectProject = false
      merged = patchSlicedSession(materializeMerged(), beforeSaved, afterSaved)
      entryKeys.forEach((key) => flushedKeySet.add(key))
      continue
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reading own keys of WorkspaceSessionState.
    const prevFields = entry.slice as unknown as Record<string, unknown>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reading own keys of WorkspaceSessionState.
    const nextFields = patchedSlice as unknown as Record<string, unknown>
    const changedFields = [
      ...new Set([...Object.keys(prevFields), ...Object.keys(nextFields)])
    ].filter((field) => prevFields[field] !== nextFields[field])

    const allMapFields = changedFields.every(
      (field) =>
        (prevFields[field] === undefined || isRecord(prevFields[field])) &&
        (nextFields[field] === undefined || isRecord(nextFields[field]))
    )
    if (!allMapFields) {
      canDirectProject = false
      merged = patchSlicedSession(materializeMerged(), beforeSaved, afterSaved)
      entryKeys.forEach((key) => flushedKeySet.add(key))
      continue
    }
    if (!mergedFields) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: shallow clone of WorkspaceSessionState.
      mergedFields = { ...(merged as unknown as Record<string, unknown>) }
    }
    for (const field of changedFields) {
      const prevMap = isRecord(prevFields[field]) ? prevFields[field] : undefined
      const nextMap = isRecord(nextFields[field]) ? nextFields[field] : undefined
      if (!clonedMaps.has(field)) {
        const baseField = mergedFields[field]
        mergedFields[field] = isRecord(baseField) ? { ...baseField } : {}
        clonedMaps.add(field)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: initialized as a plain record above.
      const target = mergedFields[field] as Record<string, unknown>
      const mapKeys = new Set([
        ...(prevMap ? Object.keys(prevMap) : []),
        ...(nextMap ? Object.keys(nextMap) : [])
      ])
      for (const key of mapKeys) {
        const nextVal = nextMap?.[key]
        if (nextVal === undefined) {
          delete target[key]
        } else if (nextVal !== prevMap?.[key]) {
          target[key] = nextVal
        }
      }
      if (nextMap === undefined) {
        potentiallyEmptied.add(field)
      }
    }
    entryKeys.forEach((key) => flushedKeySet.add(key))
    for (const [key, workspace] of Object.entries(entry.layout.workspaces)) {
      committedWorkspaces.set(key, workspace)
    }
  }

  const finalSession = materializeMerged()
  const flushedKeys = [...flushedKeySet]
  if (finalSession !== base) {
    noteSlicedSessionPatch(base, finalSession, flushedKeys)
  }
  return { session: finalSession, flushedKeys, canDirectProject, committedWorkspaces }
}
