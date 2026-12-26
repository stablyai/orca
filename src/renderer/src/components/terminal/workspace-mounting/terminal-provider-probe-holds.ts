import { useAppStore } from '../../../store/index'
import { shouldDeferHiddenRestoredTab } from './unbound-restored-terminal-tab'
import type { TerminalParkingFoundation } from './use-terminal-parking-foundation'

export type TerminalProbeHold = {
  tabIds: Set<string>
  mountTabIds?: ReadonlySet<string>
}

// A probe can delay a view, but must never restrict the workspace or unrelated tabs.
export function reconcileTerminalProbeHolds(controller: TerminalParkingFoundation): void {
  const holds = controller.probeHoldsByWorktreeRef.current
  if (!holds.size) {
    return
  }
  const state = useAppStore.getState()
  for (const [worktreeId, hold] of holds) {
    if (!controller.mountedWorktreeIdsRef.current.has(worktreeId)) {
      holds.delete(worktreeId)
      continue
    }
    const allowed = controller.backgroundMountTabIdsByWorktreeRef.current.get(worktreeId)
    const mounts = new Set<string>()
    const waiting = new Set<string>()
    for (const tab of controller.tabsByWorktree[worktreeId] ?? []) {
      if (
        hold.tabIds.has(tab.id) &&
        shouldDeferHiddenRestoredTab(tab, state) &&
        !controller.activityTerminalPortals.some(
          (portal) => portal.worktreeId === worktreeId && portal.tabId === tab.id
        )
      ) {
        waiting.add(tab.id)
      } else if (!allowed || allowed.has(tab.id)) {
        mounts.add(tab.id)
      }
    }
    if (!waiting.size) {
      holds.delete(worktreeId)
      continue
    }
    hold.tabIds = waiting
    const previous = hold.mountTabIds
    if (!previous || previous.size !== mounts.size || [...mounts].some((id) => !previous.has(id))) {
      hold.mountTabIds = mounts
    }
  }
}

export function terminalViewMountTabIds(
  holds: ReadonlyMap<string, TerminalProbeHold>,
  restrictions: ReadonlyMap<string, ReadonlySet<string>>,
  worktreeId: string
): ReadonlySet<string> | null {
  return holds.get(worktreeId)?.mountTabIds ?? restrictions.get(worktreeId) ?? null
}
