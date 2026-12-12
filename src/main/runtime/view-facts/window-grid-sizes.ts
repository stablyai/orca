// Per-window terminal grid measurements, merged incrementally by group id with per-window
// single-group fallback so a secondary window never overwrites another window's measurements.

import type { PtyGridSize } from '../../ipc/pty/delivery/pty-first-size'

type WindowGridContribution = {
  groupSizes: Map<string, PtyGridSize>
  singleGroup?: PtyGridSize
}

type GroupOwnerEntry = {
  windowId: number
  size: PtyGridSize
  order: number
}

function sameSize(a: PtyGridSize | undefined, b: PtyGridSize | undefined): boolean {
  return a !== undefined && b !== undefined && a.cols === b.cols && a.rows === b.rows
}

export class WindowGridSizes {
  private readonly byWindow = new Map<number, WindowGridContribution>()
  private readonly primaryByGroupId = new Map<string, GroupOwnerEntry>()
  /** Only populated when >1 live window measured the same group id. */
  private readonly overflowByGroupId = new Map<string, Map<number, GroupOwnerEntry>>()
  /** Merged group sizes; mutated incrementally in O(|incoming groups|). */
  private readonly mergedByGroupId: Record<string, PtyGridSize> = {}
  /** Retained when the last window closes so headless creates keep single-window fallback behavior. */
  private lastSingleGroup: PtyGridSize | undefined
  private order = 0

  get byGroupId(): Record<string, PtyGridSize> | undefined {
    return this.primaryByGroupId.size > 0 ? this.mergedByGroupId : undefined
  }

  recordWindow(
    windowId: number,
    groups: Readonly<Record<string, PtyGridSize>> | undefined,
    singleGroup: PtyGridSize | undefined
  ): void {
    if (!groups && !singleGroup) {
      return
    }
    let contribution = this.byWindow.get(windowId)
    if (!contribution) {
      contribution = { groupSizes: new Map() }
      this.byWindow.set(windowId, contribution)
    }
    if (groups) {
      for (const [groupId, size] of Object.entries(groups)) {
        const previous = contribution.groupSizes.get(groupId)
        if (sameSize(previous, size)) {
          continue
        }
        contribution.groupSizes.set(groupId, size)
        const entry: GroupOwnerEntry = { windowId, size, order: ++this.order }
        const current = this.primaryByGroupId.get(groupId)
        if (!current || current.windowId === windowId) {
          this.primaryByGroupId.set(groupId, entry)
          this.mergedByGroupId[groupId] = size
        } else {
          let overflow = this.overflowByGroupId.get(groupId)
          if (!overflow) {
            overflow = new Map()
            this.overflowByGroupId.set(groupId, overflow)
          }
          overflow.delete(windowId)
          overflow.set(current.windowId, current)
          this.primaryByGroupId.set(groupId, entry)
          this.mergedByGroupId[groupId] = size
        }
      }
    }
    if (singleGroup) {
      contribution.singleGroup = singleGroup
      this.lastSingleGroup = singleGroup
    }
  }

  /** Drops a closing window's sizes when other windows remain; keeps the last measured fallback when all close. */
  dropWindow(windowId: number): void {
    const contribution = this.byWindow.get(windowId)
    if (!contribution) {
      return
    }
    this.byWindow.delete(windowId)
    if (this.byWindow.size === 0) {
      // Preserve single-window behavior when the last desktop window closes (headless creates reuse last measured grids).
      return
    }
    for (const groupId of contribution.groupSizes.keys()) {
      const primary = this.primaryByGroupId.get(groupId)
      const overflow = this.overflowByGroupId.get(groupId)
      if (!primary) {
        continue
      }
      if (primary.windowId !== windowId) {
        overflow?.delete(windowId)
        if (overflow && overflow.size === 0) {
          this.overflowByGroupId.delete(groupId)
        }
        continue
      }
      let best: GroupOwnerEntry | undefined
      for (const candidate of overflow?.values() ?? []) {
        if (!best || candidate.order > best.order) {
          best = candidate
        }
      }
      if (best) {
        overflow?.delete(best.windowId)
        if (overflow && overflow.size === 0) {
          this.overflowByGroupId.delete(groupId)
        }
        this.primaryByGroupId.set(groupId, best)
        this.mergedByGroupId[groupId] = best.size
      } else {
        this.primaryByGroupId.delete(groupId)
        this.overflowByGroupId.delete(groupId)
        delete this.mergedByGroupId[groupId]
      }
    }
  }

  /** Single-group fallback for a workspace: prefers its holding/reporting window, then authoritative, then last measured. */
  singleGroupFor(
    preferredWindowId: number | null | undefined,
    authoritativeWindowId: number | null | undefined
  ): PtyGridSize | undefined {
    if (preferredWindowId != null) {
      const preferred = this.byWindow.get(preferredWindowId)?.singleGroup
      if (preferred) {
        return preferred
      }
    }
    if (authoritativeWindowId != null) {
      const authoritative = this.byWindow.get(authoritativeWindowId)?.singleGroup
      if (authoritative) {
        return authoritative
      }
    }
    return this.lastSingleGroup
  }
}
