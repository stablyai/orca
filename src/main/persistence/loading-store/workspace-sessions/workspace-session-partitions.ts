import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { parseWorkspaceSessionSalvaging } from '../../../../shared/workspace-session/workspace-session-salvage'
import { dedupeWorkspaceSessionBrowserWorkspaces } from '../../../../shared/workspace-session/workspace-session-browser-dedupe'
import { withoutRedundantGlobalFields } from '../../../../shared/workspace-session/workspace-session-host-field-ownership'
import {
  isExecutionHostPartition,
  normalizeWorkspaceSessionPartitionId,
  type WorkspaceSessionPartitionId
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { isTeammateViewHostId } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { withoutTeammateWorkspaces } from '../../window-session-write'

export function workspaceSessionSalvageLogDetails(result: {
  droppedCount: number
  droppedPaths: string[]
}): { count: number; fields: string[]; detailsTruncated: boolean } {
  return {
    count: result.droppedCount,
    fields: [...new Set(result.droppedPaths.map((path) => path.split('.', 1)[0]))],
    detailsTruncated: result.droppedCount > result.droppedPaths.length
  }
}

/** Validate hosts independently; local stays in legacy workspaceSession to prevent duplicate authority. */
export function parseWorkspaceSessionsByHostId(
  raw: unknown,
  defaults: WorkspaceSessionState,
  localSession?: WorkspaceSessionState
): {
  partitions: Partial<Record<WorkspaceSessionPartitionId, WorkspaceSessionState>>
  repaired: boolean
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { partitions: {}, repaired: raw !== undefined }
  }
  let repaired = false
  const partitions: Partial<Record<WorkspaceSessionPartitionId, WorkspaceSessionState>> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const hostId = normalizeWorkspaceSessionPartitionId(key)
    // Reject local/invalid aliases so they cannot shadow the canonical local partition, and drop
    // any leaked teammate-view host partition.
    if (!hostId || hostId === LOCAL_EXECUTION_HOST_ID || isTeammateViewHostId(hostId)) {
      if (isTeammateViewHostId(hostId)) {
        repaired = true
      }
      continue
    }
    const result = parseWorkspaceSessionSalvaging(value)
    if (!result.ok) {
      repaired = true
      console.error(
        `[persistence] Corrupt workspace session for host ${hostId}, using defaults:`,
        result.error
      )
      continue
    }
    if (result.droppedCount > 0) {
      console.warn(
        `[persistence] Salvaged workspace session for host ${hostId}; dropped corrupt entries:`,
        workspaceSessionSalvageLogDetails(result)
      )
      repaired = true
    }
    // Teammate homes legitimately live in `team:homes`; every execution-host partition strips
    // leaked teammate-view focus, tabs and person keys.
    const cleaned = isExecutionHostPartition(hostId)
      ? withoutTeammateWorkspaces(result.value)
      : result.value
    const deduped = dedupeWorkspaceSessionBrowserWorkspaces(cleaned)
    if (deduped !== result.value) {
      repaired = true
    }
    // Drop redundant fields before defaults restore required map entries.
    partitions[hostId] = {
      ...defaults,
      ...withoutRedundantGlobalFields(deduped, localSession)
    }
  }
  return { partitions, repaired }
}
