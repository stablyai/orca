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
    if (id.startsWith('runtime:') !== listsServerRows || (wt && wt.liveTerminalCount > 0)) {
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

// Cached rows keep the last activity, but cannot say which empty chats are still open.
export function withoutEmptyChats(row: Worktree): Worktree {
  if (!row.emptyChatAgentTypes) {
    return row
  }
  const { emptyChatAgentTypes: _icons, ...held } = row
  return held
}

export function withoutEmptyChatRows(rows: readonly Worktree[]) {
  return rows.some((row) => row.emptyChatAgentTypes) ? rows.map(withoutEmptyChats) : rows
}

// A new snapshot can withdraw chats one render before the list itself is applied.
export function confirmedChatRows(shown: readonly Worktree[], fresh: readonly Worktree[]) {
  let next: Worktree[] | undefined
  let byId: Map<string, Worktree> | undefined
  for (let i = 0; i < shown.length; i++) {
    const row = shown[i]
    if (!row?.emptyChatAgentTypes?.length) {
      continue
    }
    let current: Worktree | undefined = fresh[i]
    if (row === current) {
      continue
    }
    if (!current || row.hostId !== current.hostId || row.worktreeId !== current.worktreeId) {
      if (!byId) {
        byId = new Map()
        for (const item of fresh) {
          if (item.emptyChatAgentTypes?.length) {
            byId.set(getWorktreeRowIdentity(item), item)
          }
        }
      }
      current = byId.get(getWorktreeRowIdentity(row))
    }
    const agents = current && emptyChatAgents(current)
    if (!areStructurallyEqual(row.emptyChatAgentTypes, agents)) {
      const confirmed = agents?.length ? new Set(agents) : null
      const kept = confirmed && emptyChatAgents(row)?.filter((type) => confirmed.has(type))
      if (kept?.length === row.emptyChatAgentTypes.length) {
        continue
      }
      next ??= shown.slice()
      next[i] = kept?.length ? { ...row, emptyChatAgentTypes: kept } : withoutEmptyChats(row)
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
