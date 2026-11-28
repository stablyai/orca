import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { ExecutionHostHealth } from '../../../../../shared/execution-host/execution-host-health'
import type { SidebarHostOption } from '@/components/sidebar/worktree-list/controls/sidebar-host-options'

export type SessionMenuHostRow = {
  option: SidebarHostOption
  /** This chat runs here. */
  current: boolean
  /** Unreachable hosts stay listed so the user sees them, but can't start a session there. */
  available: boolean
}

/** Connecting, waking or disconnected hosts recover on use; these need the user to fix them first. */
const UNREACHABLE_HEALTH: ReadonlySet<ExecutionHostHealth> = new Set(['blocked', 'error'])

function hostMatches(option: SidebarHostOption, hostId: ExecutionHostId): boolean {
  return option.id === hostId || (option.aliasHostIds?.includes(hostId) ?? false)
}

/** The chat's host first, then this computer, then the rest by label; merged duplicates drop out. */
export function sessionMenuHostRows(
  options: readonly SidebarHostOption[],
  currentHostId: ExecutionHostId | null
): SessionMenuHostRow[] {
  const rows = options
    .filter((option) => !option.mergedIntoHostId)
    .map((option) => ({
      option,
      current: currentHostId !== null && hostMatches(option, currentHostId),
      available: !UNREACHABLE_HEALTH.has(option.health) && !option.wslUnavailable
    }))
  const rank = (row: SessionMenuHostRow): number =>
    row.current ? 0 : row.option.kind === 'local' ? 1 : 2
  return rows.sort((a, b) => rank(a) - rank(b) || a.option.label.localeCompare(b.option.label))
}
