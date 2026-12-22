import { WORKSPACE_GRID_VIEW_MAX_MEMBERS } from '@/lib/workspace/grid-view/workspace-grid-view-membership'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

// Membership and hosts share one key, so a single write saves both and neither can outlive the other.
const STORAGE_KEY = 'orca.workspace-grid-view.v2'
const LEGACY_MEMBERS_KEY = 'orca.workspace-grid-view.members.v1'

export type StoredWorkspaceGridView = {
  memberIds: readonly string[]
  hostIdById: Readonly<Record<string, ExecutionHostId>>
}

const EMPTY: StoredWorkspaceGridView = { memberIds: [], hostIdById: {} }

function parseMemberIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  // Why one member is kept: adding the active workspace first saves a one-member list, and the
  // menu already shows it as a member, so a restart must not drop it.
  return [
    ...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0))
  ].slice(0, WORKSPACE_GRID_VIEW_MAX_MEMBERS)
}

function parseHostIdById(
  value: unknown,
  memberIds: readonly string[]
): Record<string, ExecutionHostId> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {}
  }
  const hostIdById: Record<string, ExecutionHostId> = {}
  for (const [id, host] of Object.entries(value)) {
    const parsed = typeof host === 'string' ? parseExecutionHostId(host) : null
    if (parsed && memberIds.includes(id)) {
      hostIdById[id] = parsed.id
    }
  }
  return hostIdById
}

export function loadWorkspaceGridView(): StoredWorkspaceGridView {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      const record = typeof parsed === 'object' && parsed !== null ? parsed : {}
      const memberIds = parseMemberIds(Reflect.get(record, 'memberIds'))
      return {
        memberIds,
        hostIdById: parseHostIdById(Reflect.get(record, 'hostIdById'), memberIds)
      }
    }
    // A membership saved before hosts were stored with it carries no pins.
    const legacy = localStorage.getItem(LEGACY_MEMBERS_KEY)
    return legacy ? { memberIds: parseMemberIds(JSON.parse(legacy)), hostIdById: {} } : EMPTY
  } catch {
    return EMPTY
  }
}

/**
 * Applies one window's change to what storage holds now, rather than writing that window's whole
 * snapshot: another open window's newer members and pins survive a write from a stale window.
 */
export function updateStoredWorkspaceGridView(change: {
  addedIds?: readonly string[]
  removedIds?: readonly string[]
  hostIdById?: Readonly<Record<string, ExecutionHostId>>
}): void {
  try {
    const stored = loadWorkspaceGridView()
    const removed = new Set(change.removedIds)
    const memberIds = stored.memberIds.filter((id) => !removed.has(id))
    for (const id of change.addedIds ?? []) {
      if (!memberIds.includes(id)) {
        memberIds.push(id)
      }
    }
    const kept = memberIds.slice(0, WORKSPACE_GRID_VIEW_MAX_MEMBERS)
    const hostIdById = Object.fromEntries(
      Object.entries({ ...stored.hostIdById, ...change.hostIdById }).filter(([id]) =>
        kept.includes(id)
      )
    )
    localStorage.removeItem(LEGACY_MEMBERS_KEY)
    if (kept.length === 0) {
      localStorage.removeItem(STORAGE_KEY)
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ memberIds: kept, hostIdById }))
    }
  } catch {
    // The grid view still works for this session when device storage is unavailable.
  }
}
