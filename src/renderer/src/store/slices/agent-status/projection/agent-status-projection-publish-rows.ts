import { placeEvictionCandidate } from './agent-status-projection-capacity'
import { structuralValuesEqualIgnoringUndefined as equal } from '../../../../../../shared/collections/structural-value-equality'
import type { AgentStatusProjectionState } from './agent-status-projection-state'
import type { ProjectionTopology } from './agent-status-projection-topology'
import type { StagedProjectionRowsPublish } from './agent-status-projection-stage-rows'

/** Getter-free apply pass: commits precomputed row, index, and eviction updates into `data`. */
export function publishProjectionRows(
  data: AgentStatusProjectionState,
  topology: ProjectionTopology,
  staged: StagedProjectionRowsPublish
): void {
  const { moved, acceptedKeys, now } = topology
  for (let i = 0; i < staged.entries.length; i += 1) {
    const {
      key,
      next,
      deletedRows,
      upsertedRows,
      hasAccepted,
      afterHandle,
      orphanWorktreeId,
      nextTab,
      icon
    } = staged.entries[i]
    data.replaceContribution(key, next.contribution)
    for (let j = 0; j < deletedRows.length; j += 1) {
      const { rowKey, oldOwner } = deletedRows[j]
      if (oldOwner) {
        const b = data.worktrees.get(oldOwner)!
        b.keys.delete(rowKey)
        b.revision = ++data.nextRowRevision
        data.touchedWorktrees.add(oldOwner)
        data.notices.add(`row\0${rowKey}`)
        data.notices.add(`list\0${oldOwner}`)
      }
      data.rows.delete(rowKey)
    }
    for (let j = 0; j < upsertedRows.length; j += 1) {
      const { row, storedRow, worktreeId, changed } = upsertedRows[j]
      const b = data.getBucket(worktreeId)
      b.keys.add(row.paneKey)
      if (changed) {
        data.rows.set(row.paneKey, storedRow)
        b.revision = ++data.nextRowRevision
        data.touchedWorktrees.add(worktreeId)
        data.notices.add(`row\0${row.paneKey}`)
        data.notices.add(`list\0${worktreeId}`)
      }
    }
    const hadOwner = data.ownerForSource.has(key)
    if (next.rows.length && next.worktreeId) {
      const rowKeys =
        next.rows.length === 1 ? [next.rows[0].paneKey] : next.rows.map((row) => row.paneKey)
      data.rowsForSource.set(key, rowKeys)
      data.ownerForSource.set(key, next.worktreeId)
    } else {
      data.rowsForSource.delete(key)
      data.ownerForSource.delete(key)
    }
    if (hadOwner !== data.ownerForSource.has(key)) {
      data.rowOwnersRevision++
    }
    const mobileBefore = data.mobileOwners.get(key)
    const mobileAfter =
      hasAccepted && next.tabId && data.tabs.has(next.tabId)
        ? data.tabWorktrees.get(next.tabId)
        : undefined
    if (mobileBefore !== mobileAfter) {
      if (mobileBefore) {
        const keys = data.mobileKeys.get(mobileBefore)
        keys?.delete(key)
        if (!keys?.size) {
          data.mobileKeys.delete(mobileBefore)
          data.mobileOutputs.delete(mobileBefore)
        }
      }
      if (mobileAfter) {
        const keys = data.mobileKeys.get(mobileAfter) ?? new Set<string>()
        keys.add(key)
        data.mobileKeys.set(mobileAfter, keys)
        data.mobileOwners.set(key, mobileAfter)
      } else {
        data.mobileOwners.delete(key)
      }
    }
    if (mobileBefore && (mobileBefore !== mobileAfter || acceptedKeys.has(key))) {
      data.mobileOutputs.delete(mobileBefore)
    }
    if (mobileAfter && (mobileBefore !== mobileAfter || acceptedKeys.has(key))) {
      data.mobileOutputs.delete(mobileAfter)
    }
    const beforeHandle = data.handleByKey.get(key)
    if (beforeHandle !== afterHandle) {
      if (beforeHandle) {
        const keys = data.keysByHandle.get(beforeHandle)
        keys?.delete(key)
        if (!keys?.size) {
          data.keysByHandle.delete(beforeHandle)
        }
      }
      if (afterHandle) {
        const keys = data.keysByHandle.get(afterHandle) ?? new Set<string>()
        keys.add(key)
        data.keysByHandle.set(afterHandle, keys)
        data.handleByKey.set(key, afterHandle)
      } else {
        data.handleByKey.delete(key)
      }
    }
    const priorOrphanOwner = data.orphanOwners.get(key)
    if (priorOrphanOwner) {
      const keys = data.orphansByOwner.get(priorOrphanOwner)
      keys?.delete(key)
      if (!keys?.size) {
        data.orphansByOwner.delete(priorOrphanOwner)
      }
      data.orphanOwners.delete(key)
    }
    if (orphanWorktreeId) {
      const keys = data.orphansByOwner.get(orphanWorktreeId) ?? new Set<string>()
      keys.add(key)
      data.orphansByOwner.set(orphanWorktreeId, keys)
      data.orphanOwners.set(key, orphanWorktreeId)
    }
    const priorIcon = data.icons.get(key)
    const oldTab = data.acceptedTabByKey.get(key)
    if (oldTab && oldTab !== nextTab) {
      const keys = data.acceptedByTab.get(oldTab)
      keys?.delete(key)
      if (!keys?.size) {
        data.acceptedByTab.delete(oldTab)
      }
    }
    if (nextTab) {
      const keys = data.acceptedByTab.get(nextTab) ?? new Set<string>()
      keys.add(key)
      data.acceptedByTab.set(nextTab, keys)
      data.acceptedTabByKey.set(key, nextTab)
    } else {
      data.acceptedTabByKey.delete(key)
    }
    if (moved.has(key)) {
      data.ranks.delete(key)
    }
    if (hasAccepted && !data.ranks.has(key)) {
      data.ranks.set(key, data.nextRank++)
    }
    if (!hasAccepted) {
      data.ranks.delete(key)
    }
    const candidate = next.candidate ? { ...next.candidate, rank: data.ranks.get(key) ?? 0 } : null
    if (candidate) {
      data.candidates.set(key, candidate)
    } else {
      data.candidates.delete(key)
    }
    placeEvictionCandidate(
      {
        dead: data.deadCandidates,
        fresh: data.freshCandidates,
        liveStale: data.liveStaleCandidates,
        liveDone: data.liveDoneCandidates,
        expiries: data.candidateExpiries
      },
      key,
      candidate,
      now
    )
    if (moved.has(key) || !equal(priorIcon, icon)) {
      if (priorIcon) {
        data.replaceIcon(key, priorIcon, false)
      }
      if (icon) {
        data.icons.set(key, icon)
        data.replaceIcon(key, icon, true)
      } else {
        data.icons.delete(key)
      }
    }
  }
}
