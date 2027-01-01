import {
  parkedTerminalTabCoverage,
  type ParkedTerminalPtyEligibility
} from '../output-watchers/parked-terminal-tab-coverage'
/** Keep unrestorable live PTYs mounted through force-park so remount cannot orphan their shells. */
import { isEvictionExemptTerminalPty } from './terminal-hidden-worktree-retention'
import { getTabIdsResumingInPlace } from '@/lib/agent-session/resume/pane-spawn-deferral-registry'
import type { ParkableTerminalTabModel } from '../output-watchers/terminal-parked-watcher-reconciliation'

/** Check every split PTY plus tab.ptyId fallback; the first leaf alone misses unrestorable siblings. Retention is per tab, so one exempt pane pins its split siblings beyond the budget; sibling tabs remain evictable. */
export function isEvictionExemptTerminalTab(
  tab: ParkableTerminalTabModel,
  worktreeId: string,
  allowsParking?: ParkedTerminalPtyEligibility
): boolean {
  if (isEvictionExemptTerminalPty(tab.ptyId, worktreeId, allowsParking)) {
    return true
  }
  return parkedTerminalTabCoverage(worktreeId, tab).panes.some((pane) =>
    isEvictionExemptTerminalPty(pane.ptyId, worktreeId, allowsParking)
  )
}

/** Memoize once per worktree; individual checks reread store and may walk layout trees. */
export function selectEvictionExemptTerminalTabIds(
  worktreeId: string,
  tabs: readonly ParkableTerminalTabModel[]
): ReadonlySet<string> {
  const exemptTabIds = new Set<string>()
  // Why: a pane with a start in flight may still hold the PTY it replaces; unmounting it would kill that PTY.
  const resumingTabIds = getTabIdsResumingInPlace()
  for (const tab of tabs) {
    if (resumingTabIds.has(tab.id) || isEvictionExemptTerminalTab(tab, worktreeId)) {
      exemptTabIds.add(tab.id)
    }
  }
  return exemptTabIds
}
