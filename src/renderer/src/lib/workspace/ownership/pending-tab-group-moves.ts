import type { ClaimResult } from '../../../../../shared/window-ownership/window-ownership-contracts'

// Main cannot see a desktop-only tab added after it selected the group's tabs.
const moving = new Map<string, Set<string>>()
let returning = false

// A tab window closes on a successful return. Only an abort or teardown releases its hold.
export function setTabWindowReturning(value: boolean): void {
  returning = value
}

export function isTabWindowReturning(): boolean {
  return returning
}

export function isTabGroupMoving(worktreeId: string, groupId: string): boolean {
  return moving.get(worktreeId)?.has(groupId) ?? false
}

export async function runTabGroupMove(
  worktreeId: string,
  groupId: string,
  move: () => Promise<ClaimResult>
): Promise<ClaimResult> {
  const groups = moving.get(worktreeId) ?? new Set<string>()
  if (groups.has(groupId)) {
    return { ok: false, code: 'busy' }
  }
  groups.add(groupId)
  moving.set(worktreeId, groups)
  try {
    return await move()
  } finally {
    groups.delete(groupId)
    if (!groups.size) {
      moving.delete(worktreeId)
    }
  }
}
