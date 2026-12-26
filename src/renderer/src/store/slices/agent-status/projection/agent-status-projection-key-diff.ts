import type { AgentStatusProjectionState } from './agent-status-projection-state'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { readRecordChanges } from '../../../record-transitions/keyed-record-change-reads'

export const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

export function collectOwnKeys(
  left: Record<string, unknown> | undefined,
  right: Record<string, unknown> | undefined
): Set<string> {
  const keys = new Set<string>()
  if (left) {
    for (const key in left) {
      if (Object.hasOwn(left, key)) {
        keys.add(key)
      }
    }
  }
  if (right) {
    for (const key in right) {
      if (Object.hasOwn(right, key)) {
        keys.add(key)
      }
    }
  }
  return keys
}

/** Keys whose value differs between two versions of a record; every key when there is no earlier one. */
export function changedRecordKeys(
  next: Record<string, unknown>,
  previous: Record<string, unknown> | undefined
): string[] {
  if (next === previous) {
    return []
  }
  const diff = previous ? readRecordChanges(next, previous) : null
  const keys = diff?.kind === 'addressed' ? diff.keys : collectOwnKeys(previous, next)
  return [...keys].filter((key) => next[key] !== previous?.[key])
}

/**
 * Re-resolves each touched terminal tab id to its last listing in workspace order, as a pass over
 * every bucket assigns it. Why: a full resync skips unchanged buckets, but tab ids repeat across
 * workspaces, so a frame touching only A's copy must not take the id from B's untouched copy.
 */
export function resolveRepeatedTabOwners(
  tabsByWorktree: Record<string, readonly TerminalTab[]>,
  nextTabs: Map<string, TerminalTab | null>,
  nextTabOwners: Map<string, string | null>
): void {
  for (const owner in tabsByWorktree) {
    if (!Object.hasOwn(tabsByWorktree, owner)) {
      continue
    }
    for (const tab of tabsByWorktree[owner]) {
      if (nextTabs.has(tab.id)) {
        nextTabs.set(tab.id, tab)
        nextTabOwners.set(tab.id, owner)
      }
    }
  }
}

/** Row keys whose applied remote context changed, including re-keyed chats and a first or last host. */
export function changedRemoteRowKeys(
  before: AgentStatusProjectionState['remoteRows'],
  after: AgentStatusProjectionState['remoteRows']
): ReadonlySet<string> {
  if (before === after) {
    return EMPTY_STRING_SET
  }
  let keys: Set<string> | undefined
  for (const key in before) {
    if (Object.hasOwn(before, key) && before[key] !== after[key]) {
      ;(keys ??= new Set()).add(key)
    }
  }
  for (const key in after) {
    if (Object.hasOwn(after, key) && !Object.hasOwn(before, key) && before[key] !== after[key]) {
      ;(keys ??= new Set()).add(key)
    }
  }
  return keys ?? EMPTY_STRING_SET
}
