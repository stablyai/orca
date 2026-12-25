import type { Range } from '@tanstack/react-virtual'
import { extractWorktreeVirtualRowIndexes } from '../../../sidebar/worktree-list/viewport/virtual-rows'

export const VAULT_GROUP_HEADER_ROW_HEIGHT = 32
export const VAULT_SESSION_ROW_HEIGHT = 98
export const VAULT_GROUP_MORE_ROW_HEIGHT = 28

export type VaultVirtualRow = { type: 'group' | 'session' | 'group-more' }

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
