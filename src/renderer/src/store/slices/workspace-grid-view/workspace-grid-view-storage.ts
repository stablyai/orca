import { WORKSPACE_GRID_VIEW_MAX_MEMBERS } from '@/lib/workspace/grid-view/workspace-grid-view-membership'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

const STORAGE_KEY = 'orca.workspace-grid-view.members.v1'
const HOSTS_STORAGE_KEY = 'orca.workspace-grid-view.hosts.v1'

export function loadWorkspaceGridViewMemberIds(): readonly string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    // Why one member is kept: adding the active workspace first saves a one-member list, and the
    // menu already shows it as a member, so a restart must not drop it.
    return [
      ...new Set(parsed.filter((id): id is string => typeof id === 'string' && id.length > 0))
    ].slice(0, WORKSPACE_GRID_VIEW_MAX_MEMBERS)
  } catch {
    return []
  }
}

export function saveWorkspaceGridViewMemberIds(memberIds: readonly string[]): void {
  try {
    if (memberIds.length === 0) {
      localStorage.removeItem(STORAGE_KEY)
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(memberIds))
    }
  } catch {
    // The grid view still works for this session when device storage is unavailable.
  }
}

/** Each member's host, kept with the membership so a restart does not drop the user's copy choice. */
export function loadWorkspaceGridViewHostIdById(
  memberIds: readonly string[]
): Readonly<Record<string, ExecutionHostId>> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(HOSTS_STORAGE_KEY) ?? '{}')
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {}
    }
    const hostIdById: Record<string, ExecutionHostId> = {}
    for (const [id, value] of Object.entries(parsed)) {
      const host = typeof value === 'string' ? parseExecutionHostId(value) : null
      if (host && memberIds.includes(id)) {
        hostIdById[id] = host.id
      }
    }
    return hostIdById
  } catch {
    return {}
  }
}

export function saveWorkspaceGridViewHostIdById(
  hostIdById: Readonly<Record<string, ExecutionHostId>>
): void {
  try {
    if (Object.keys(hostIdById).length === 0) {
      localStorage.removeItem(HOSTS_STORAGE_KEY)
    } else {
      localStorage.setItem(HOSTS_STORAGE_KEY, JSON.stringify(hostIdById))
    }
  } catch {
    // The hosts still apply for this session when device storage is unavailable.
  }
}
