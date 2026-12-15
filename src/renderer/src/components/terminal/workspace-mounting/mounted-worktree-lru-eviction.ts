import { useAppStore } from '../../../store/index'
import type { TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { ActivityTerminalPortalTarget } from '../../activity/terminal-portal/activity-terminal-portal'
import { isEvictionExemptTerminalTab } from '../../terminal-pane/parking/retention/terminal-eviction-exempt-tabs'
import { getClientHostedBrowserRows } from '../../../runtime/browser/client-hosting/client-hosted-browser-row-state'
import { layoutHoldsOnlyOverlayViews } from '../workbench/released-layout-eligibility'

// Keep recently visited worktrees mounted beyond hot-retain; evict older cold-parked shells in LRU order.
const MOUNTED_WORKTREE_LRU_LIMIT = 8

type MountedWorktreeRecency = {
  seq: number
  touched: Map<string, number>
}

const recencyByMountSet = new WeakMap<ReadonlySet<string>, MountedWorktreeRecency>()

function getMountedWorktreeRecency(mountSet: ReadonlySet<string>): MountedWorktreeRecency {
  let recency = recencyByMountSet.get(mountSet)
  if (!recency) {
    recency = { seq: 0, touched: new Map() }
    recencyByMountSet.set(mountSet, recency)
  }
  return recency
}

export function touchMountedWorktreeRecency(
  mountSet: ReadonlySet<string>,
  worktreeId: string
): void {
  const recency = getMountedWorktreeRecency(mountSet)
  recency.touched.set(worktreeId, ++recency.seq)
}

export function forgetMountedWorktreeRecency(
  mountSet: ReadonlySet<string>,
  worktreeId: string
): void {
  recencyByMountSet.get(mountSet)?.touched.delete(worktreeId)
}

export function evictColdParkedMountedWorktrees(args: {
  mountedWorktreeIds: Set<string>
  backgroundMountTabIdsByWorktree: Map<string, ReadonlySet<string>>
  activationDeferredMountTabIdsByWorktree: Map<string, ReadonlySet<string>>
  renderedActiveWorktreeId: string | null
  startupHeldWorktreeId: string | null
  effectiveParkedTerminalWorktreeIds: ReadonlySet<string>
  forceParkedTerminalWorktreeIds: ReadonlySet<string>
  measurableBackgroundWorktreeIds: ReadonlySet<string>
  prewarmLeases: ReadonlyMap<string, unknown>
  activityTerminalPortals: readonly Pick<ActivityTerminalPortalTarget, 'worktreeId'>[]
  tabsByWorktree: Readonly<Record<string, readonly TerminalTab[] | undefined>>
  groupsByWorktree: Readonly<Record<string, readonly TabGroup[] | undefined>>
  pendingStartupByTabId: Readonly<Record<string, unknown>>
  evictionExemptTerminalTabIds: ReadonlySet<string>
}): void {
  if (args.mountedWorktreeIds.size <= MOUNTED_WORKTREE_LRU_LIMIT) {
    return
  }
  const recency = getMountedWorktreeRecency(args.mountedWorktreeIds)
  const storeState = useAppStore.getState()
  const activityPortalWorktreeIds = new Set(
    args.activityTerminalPortals.map((portal) => portal.worktreeId)
  )
  const evictable: { id: string; touchedSeq: number }[] = []
  for (const id of args.mountedWorktreeIds) {
    if (
      id === args.renderedActiveWorktreeId ||
      id === args.startupHeldWorktreeId ||
      !args.effectiveParkedTerminalWorktreeIds.has(id) ||
      args.forceParkedTerminalWorktreeIds.has(id) ||
      args.measurableBackgroundWorktreeIds.has(id) ||
      args.prewarmLeases.has(id) ||
      activityPortalWorktreeIds.has(id)
    ) {
      continue
    }
    if (
      (storeState.browserTabsByWorktree[id]?.length ?? 0) > 0 ||
      getClientHostedBrowserRows(id).length > 0
    ) {
      continue
    }
    const worktreeTabs = args.tabsByWorktree[id] ?? []
    if (
      worktreeTabs.some(
        (tab) =>
          args.pendingStartupByTabId[tab.id] !== undefined ||
          args.evictionExemptTerminalTabIds.has(tab.id) ||
          isEvictionExemptTerminalTab(tab, id)
      )
    ) {
      continue
    }
    if (!layoutHoldsOnlyOverlayViews(id, args.groupsByWorktree[id] ?? [])) {
      continue
    }
    evictable.push({ id, touchedSeq: recency.touched.get(id) ?? 0 })
  }
  if (evictable.length === 0) {
    return
  }
  evictable.sort((a, b) => a.touchedSeq - b.touchedSeq)
  let excess = args.mountedWorktreeIds.size - MOUNTED_WORKTREE_LRU_LIMIT
  for (const candidate of evictable) {
    if (excess <= 0) {
      break
    }
    args.mountedWorktreeIds.delete(candidate.id)
    args.backgroundMountTabIdsByWorktree.delete(candidate.id)
    args.activationDeferredMountTabIdsByWorktree.delete(candidate.id)
    recency.touched.delete(candidate.id)
    excess -= 1
  }
}
