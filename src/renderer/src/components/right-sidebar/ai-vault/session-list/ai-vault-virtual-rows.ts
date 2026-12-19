import type { Range } from '@tanstack/react-virtual'
import { extractWorktreeVirtualRowIndexes } from '../../../sidebar/worktree-list/viewport/virtual-rows'

import type { AiVaultListRow } from './AiVaultVirtualRow'
import type { AiVaultSessionListGroup } from './ai-vault-session-filters'

export function buildVaultRows(
  groups: readonly AiVaultSessionListGroup[],
  collapsedGroups: ReadonlySet<string>
): AiVaultListRow[] {
  const rows: AiVaultListRow[] = []
  for (const sessionGroup of groups) {
    const label = sessionGroup.label
    if (label !== null) {
      rows.push({ type: 'group', group: { ...sessionGroup, label } })
    }
    if (label === null || !collapsedGroups.has(sessionGroup.key)) {
      for (const session of sessionGroup.sessions) {
        rows.push({ type: 'session', groupKey: sessionGroup.key, session })
      }
    }
  }
  return rows
}

export const VAULT_GROUP_HEADER_ROW_HEIGHT = 32
export const VAULT_SESSION_ROW_HEIGHT = 98

export type VaultVirtualRow = { type: 'group' | 'session' }

export function getVaultStickyHeaderIndexes(rows: readonly VaultVirtualRow[]): number[] {
  const indexes: number[] = []
  rows.forEach((row, index) => {
    if (row.type === 'group') {
      indexes.push(index)
    }
  })
  return indexes
}

export function extractVaultVirtualRowIndexes(args: {
  range: Range
  stickyHeaderIndexes: readonly number[]
}): number[] {
  return extractWorktreeVirtualRowIndexes(args)
}
