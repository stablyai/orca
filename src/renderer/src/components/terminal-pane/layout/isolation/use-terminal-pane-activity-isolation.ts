import { cancelTrackedFrames } from '@/lib/dom/tracked-animation-frames'
import { useEffect, useLayoutEffect } from 'react'
import { applyExpandedLayoutTo, restoreExpandedLayoutFrom } from '../expand/expanded-pane-layout'
import { safeFit } from '@/lib/pane-manager/terminal-fit/pane-fit'
import { resolvePaneKeyForManager } from '@/lib/pane-manager/pane-key-resolution'
import type { TerminalPaneGroups } from '../../controller/terminal-pane-groups'

export function useTerminalPaneActivityIsolation({
  tabSurface,
  paneHost,
  expansion,
  mount
}: Pick<TerminalPaneGroups, 'tabSurface' | 'paneHost' | 'expansion' | 'mount'>): void {
  const { isolatedPaneKey, tabId } = tabSurface
  const { containerRef, managerRef, paneCount } = paneHost
  const { activityIsolationSnapshotRef, pendingPaneSizeRefreshFrameIdsRef } = expansion
  const { terminalManager } = mount
  useLayoutEffect(() => {
    if (!terminalManager || managerRef.current !== terminalManager) {
      return
    }
    const snapshots = activityIsolationSnapshotRef.current
    const scheduleRefit = (): number =>
      requestAnimationFrame(() => {
        const manager = managerRef.current
        if (!manager) {
          return
        }
        for (const pane of manager.getPanes()) {
          safeFit(pane)
        }
      })
    if (isolatedPaneKey === null) {
      restoreExpandedLayoutFrom(snapshots)
      const frame = scheduleRefit()
      return () => cancelAnimationFrame(frame)
    }
    const manager = managerRef.current
    const resolution = resolvePaneKeyForManager(tabId, isolatedPaneKey, manager)
    const resolvedPaneId = resolution.status === 'resolved' ? resolution.numericPaneId : null
    const applied =
      resolvedPaneId !== null &&
      ((manager?.getPanes().length ?? 0) <= 1 ||
        applyExpandedLayoutTo(resolvedPaneId, {
          managerRef,
          containerRef,
          expandedStyleSnapshotRef: activityIsolationSnapshotRef
        }))
    if (!applied) {
      restoreExpandedLayoutFrom(snapshots)
      const root = containerRef.current?.firstElementChild
      if (root instanceof HTMLElement) {
        snapshots.set(root, { display: root.style.display, flex: root.style.flex })
        root.style.display = 'none'
      }
      const frame = scheduleRefit()
      return () => cancelAnimationFrame(frame)
    }
    const frame = scheduleRefit()
    return () => cancelAnimationFrame(frame)
  }, [
    isolatedPaneKey,
    paneCount,
    tabId,
    activityIsolationSnapshotRef,
    containerRef,
    managerRef,
    terminalManager
  ])

  useEffect(() => {
    const snapshots = activityIsolationSnapshotRef.current
    return () => {
      restoreExpandedLayoutFrom(snapshots)
      cancelTrackedFrames(pendingPaneSizeRefreshFrameIdsRef)
    }
  }, [activityIsolationSnapshotRef, pendingPaneSizeRefreshFrameIdsRef])
}
