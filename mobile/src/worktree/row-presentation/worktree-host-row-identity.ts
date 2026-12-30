import { composeWorktreeHostIdentity } from '../../../../src/shared/worktree/host-qualified-identity'
import { areStructurallyEqual } from '../catalog/structural-equality'
import type { Worktree } from '../workspace-list/workspace-list-types'

type WorktreeRowIdentitySource = Pick<Worktree, 'worktreeId' | 'hostId'>

export function getWorktreeRowIdentity(row: WorktreeRowIdentitySource): string {
  return composeWorktreeHostIdentity(row.hostId, row.worktreeId)
}

export function isSameWorktreeRow(
  a: WorktreeRowIdentitySource,
  b: WorktreeRowIdentitySource
): boolean {
  return getWorktreeRowIdentity(a) === getWorktreeRowIdentity(b)
}

/** Drops only the removed row, leaving a same-id workspace on another host visible. */
export function removeWorktreeRow(
  list: readonly Worktree[],
  removed: WorktreeRowIdentitySource
): Worktree[] {
  return list.filter((entry) => !isSameWorktreeRow(entry, removed))
}

export function clearConfirmedActiveWorktreeIdentity(
  pending: string | null,
  confirmed: readonly Worktree[]
): string | null {
  return pending && confirmed.some((w) => getWorktreeRowIdentity(w) === pending && w.isActive)
    ? null
    : pending
}

/** Server rows come in their own list, so each list confirms only its own rows' sleep. */
export function retainLiveSleptWorktreeIdentities(
  previous: Set<string>,
  confirmed: readonly Worktree[],
  listsServerRows: boolean
): Set<string> {
  if (previous.size === 0) {
    return previous
  }
  const confirmedByIdentity = new Map<string, Worktree>()
  for (const worktree of confirmed) {
    const identity = getWorktreeRowIdentity(worktree)
    // Preserve first-match-wins for duplicate row identities.
    if (!confirmedByIdentity.has(identity)) {
      confirmedByIdentity.set(identity, worktree)
    }
  }
  const still = new Set<string>()
  for (const id of previous) {
    const wt = confirmedByIdentity.get(id)
    // A chat keeps its workspace active without a terminal.
    const active = wt && (wt.liveTerminalCount > 0 || wt.hasHostSidebarActivity)
    if (id.startsWith('runtime:') !== listsServerRows || active) {
      still.add(id)
    }
  }
  return still.size === previous.size ? previous : still
}

export function emptyChatAgents(row: Worktree) {
  const types = row.emptyChatAgentTypes
  return Array.isArray(types) && types.every((type) => typeof type === 'string' && type.trim())
    ? types
    : undefined
}

export function withoutEmptyChats(row: Worktree): Worktree {
  return row.emptyChatAgentTypes ? { ...row, emptyChatAgentTypes: undefined } : row
}

export function withoutEmptyChatRows<T extends readonly Worktree[]>(rows: T) {
  return rows.some((row) => row.emptyChatAgentTypes) ? rows.map(withoutEmptyChats) : rows
}

// A relay collapses local and SSH twins. Optimistic edits retain the same icon array.
function chatRowKey(row: Worktree) {
  const key = typeof row.identity?.key === 'string' ? row.identity.key : ''
  return !key && row.hostId?.startsWith('runtime:')
    ? row.emptyChatAgentTypes
    : `${key}|${getWorktreeRowIdentity(row)}`
}

// A new snapshot can withdraw chats one render before the list itself is applied.
export function confirmedChatRows(
  shown: readonly Worktree[],
  fresh: readonly Worktree[],
  stale?: ReadonlySet<string>
) {
  let next: Worktree[] | undefined
  let byId: Map<ReturnType<typeof chatRowKey>, Worktree> | undefined
  for (let i = 0; i < shown.length; i++) {
    const row = shown[i]
    let hit: Worktree | undefined = fresh[i]
    const held = row?.hostId && stale?.has(row.hostId)
    if (!row?.emptyChatAgentTypes?.length || (row === hit && !held)) {
      continue
    }
    if (!held && (!hit || chatRowKey(row) !== chatRowKey(hit))) {
      byId ??= fresh.reduce(
        (index, item) =>
          item.emptyChatAgentTypes?.length ? index.set(chatRowKey(item), item) : index,
        new Map<ReturnType<typeof chatRowKey>, Worktree>()
      )
      hit = byId.get(chatRowKey(row))
    }
    const agents = !held && hit && isSameWorktreeRow(row, hit) ? emptyChatAgents(hit) : undefined
    if (!areStructurallyEqual(row.emptyChatAgentTypes, agents)) {
      next ??= shown.slice()
      next[i] = agents?.length ? { ...row, emptyChatAgentTypes: agents } : withoutEmptyChats(row)
    }
  }
  return next ?? shown
}

export function applyWorktreeRowDisplayState(
  base: Worktree[],
  sleptIds: ReadonlySet<string>,
  optimisticActiveIdentity: string | null
): Worktree[] {
  if (sleptIds.size === 0 && optimisticActiveIdentity === null) {
    return base
  }
  return base.map((w) => {
    const slept = sleptIds.has(getWorktreeRowIdentity(w))
      ? {
          emptyChatAgentTypes: undefined,
          liveTerminalCount: 0,
          hasAttachedPty: false,
          hasHostSidebarActivity: false,
          sidebarStatus: undefined,
          status: 'inactive' as const
        }
      : null
    const active =
      optimisticActiveIdentity !== null
        ? { isActive: getWorktreeRowIdentity(w) === optimisticActiveIdentity }
        : null
    return slept || active ? { ...w, ...slept, ...active } : w
  })
}
