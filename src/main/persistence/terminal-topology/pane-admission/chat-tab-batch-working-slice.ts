// Working-copy helpers for applying multi-step chat-tab batches on per-step slices in O(K + N).

import { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { SessionRefsIndex } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import type {
  PartitionHeldLayout,
  WorkspaceHeldLayout
} from '../../loading-store/workspace-sessions/held-layouts'
import type { BatchedChatTabCommand } from './chat-tab-batch-admission'
import type { PaneCommandIds } from './pane-admission-slice-load'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function chatCommandSliceIds(command: BatchedChatTabCommand): PaneCommandIds {
  if (command.type === 'closeTabs') {
    return { workspace: command.workspace, tabIds: command.tabIds, leafIds: [] }
  }
  return {
    workspace: command.workspace,
    tabIds: [command.tabId, command.afterTabId],
    leafIds: [],
    groupIds: [command.groupId, command.split?.besideGroupId, command.split?.besideLastGroupId]
  }
}

export function cloneSessionRefsIndex(source: SessionRefsIndex): SessionRefsIndex {
  const copy: SessionRefsIndex = new ReverseIndexedMap((value) => value)
  for (const [key, refs] of source.entries()) {
    copy.set(key, refs)
  }
  return copy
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

export function hasLoneChooser(views: PartitionHeldLayout | undefined, key: string): boolean {
  const first = views?.[key]?.emptyGroups?.[0]
  return Boolean(first && !first.split)
}

export function finalizeWorkingSession(
  working: Record<string, unknown>,
  emptiedFields: ReadonlySet<string>
): WorkspaceSessionState {
  for (const field of emptiedFields) {
    const value = working[field]
    if (isRecord(value) && Object.keys(value).length === 0) {
      delete working[field]
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: working starts as `{ ...session }` and only receives WorkspaceSessionState field deltas.
  return working as unknown as WorkspaceSessionState
}
