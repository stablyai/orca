// Apply many chat-tab opens/closes to a partition in one load/merge pass and one durable write.

import {
  executionHostOfPartition,
  type WorkspaceSessionPartitionId
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import {
  groupShareRef,
  tabShareRef
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  heldLayoutLoadContext,
  type PartitionHeldLayout
} from '../../loading-store/workspace-sessions/held-layouts'
import {
  batchedCommandContext,
  batchedCommandIds,
  heldOutsideSlice,
  mergeDisjointSlices,
  type BatchedChatTabCommand,
  type BatchedChatTabRefusal,
  type BatchedChatTabStep,
  type BatchSliceEntry
} from './chat-tab-batch-merge'
import { recordCleanCommittedSlice } from './committed-slice-projection'
import { loadPaneCommandSlice } from './pane-admission-slice-load'
import { isReplayingFullSlicedOracle } from './sliced-command-load-oracle'
import { applyCommandToSession, type PaneLayoutChange } from './terminal-pane-admission'

export type { BatchedChatTabCommand, BatchedChatTabRefusal, BatchedChatTabStep }

/**
 * Apply a batch of chat-tab changes to one partition in a single commit.
 * Disjoint workspaces share one cached refs index and one top-level map clone; colliding or
 * special-case workspaces flush and delegate to `applyCommandToSession` for exact equivalence.
 */
export function applyChatTabBatchToSession(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  steps: readonly BatchedChatTabStep[],
  views?: PartitionHeldLayout
): PaneLayoutChange<BatchedChatTabRefusal[]> {
  let currentSession = session
  let currentViews = views
  const refused: BatchedChatTabRefusal[] = []
  const writtenWorkspaces = new Set<string>()
  const sliceByKey = new Map<string, BatchSliceEntry>()
  const uniqueSlices: BatchSliceEntry[] = []
  const touchedTabIds = new Set<string>()
  let lastCommittedWorkspaces: Map<string, WorkspaceLayout> | null = null
  let lastCommittedKeys: string[] = []
  let flushCount = 0
  let canDirectProject = true

  const flushSlices = (): void => {
    if (uniqueSlices.length === 0) {
      return
    }
    const merged = mergeDisjointSlices(currentSession, uniqueSlices)
    if (merged.session !== currentSession) {
      currentSession = merged.session
      flushCount++
      if (!merged.canDirectProject || flushCount > 1) {
        canDirectProject = false
        lastCommittedWorkspaces = null
      } else {
        lastCommittedWorkspaces = merged.committedWorkspaces
        lastCommittedKeys = merged.flushedKeys
      }
    }
    sliceByKey.clear()
    uniqueSlices.length = 0
    touchedTabIds.clear()
  }

  const applySequentialStep = (step: BatchedChatTabStep): void => {
    flushSlices()
    canDirectProject = false
    const loadContext = currentViews
      ? { ...nameBasedLoadContext(), ...heldLayoutLoadContext(currentViews) }
      : nameBasedLoadContext()
    for (let pass = 0; pass < 2; pass++) {
      const loaded =
        (!ORCA_LAYOUT_OWNER_IS_MAIN || Boolean(currentViews?.[step.worktreeId]?.emptyGroups?.length)
          ? null
          : loadPaneCommandSlice(hostId, currentSession, step.initialIds, {
              ...loadContext,
              emptyGroupKeys: () => []
            })?.loaded) ?? loadWorkspaceLayoutWithoutReport(hostId, currentSession, loadContext)
      const command = step.nextCommand(
        loaded.layout.workspaces[step.worktreeId],
        loaded.desktopView.activeGroupIdByWorktree?.[step.worktreeId],
        currentSession
      )
      if (!command) {
        break
      }
      if (
        command.type === 'closeTabs' &&
        step.admitClose &&
        !step.admitClose(currentSession, command)
      ) {
        break
      }
      const applied = applyCommandToSession(hostId, currentSession, command, currentViews)
      if (!applied.value.ok) {
        refused.push({ worktreeId: step.worktreeId, type: command.type, code: applied.value.code })
        break
      }
      if (applied.session) {
        currentSession = applied.session
        for (const key of applied.workspaces ?? [step.worktreeId]) {
          writtenWorkspaces.add(key)
        }
      }
      if (applied.views !== undefined) {
        currentViews = applied.views
      }
      if (!step.reopenAfterClose || command.type !== 'closeTabs') {
        break
      }
    }
  }

  const testing = import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test'
  const forceSequential = !ORCA_LAYOUT_OWNER_IS_MAIN || (testing && isReplayingFullSlicedOracle())

  for (const step of steps) {
    if (forceSequential || Boolean(currentViews?.[step.worktreeId]?.emptyGroups?.length)) {
      applySequentialStep(step)
      continue
    }
    const baseLoadContext = currentViews
      ? {
          ...nameBasedLoadContext(),
          ...heldLayoutLoadContext(currentViews),
          emptyGroupKeys: () => []
        }
      : { ...nameBasedLoadContext(), emptyGroupKeys: () => [] }

    let entry = sliceByKey.get(step.worktreeId)
    const stepTabIds = step.initialIds.tabIds.filter((id): id is string => id !== undefined)
    if (stepTabIds.some((id) => touchedTabIds.has(id) && (!entry || !entry.tiedTabIds.has(id)))) {
      flushSlices()
      entry = undefined
    }
    if (!entry) {
      const loadedSlice = loadPaneCommandSlice(
        hostId,
        currentSession,
        step.initialIds,
        baseLoadContext
      )
      if (!loadedSlice) {
        applySequentialStep(step)
        continue
      }
      const keys = Object.keys(loadedSlice.loaded.layout.workspaces)
      if (keys.some((key) => sliceByKey.has(key))) {
        flushSlices()
        applySequentialStep(step)
        continue
      }
      const workspace = loadedSlice.loaded.layout.workspaces[step.worktreeId]
      const tiedTabIds = new Set(stepTabIds)
      const tiedGroupIds = new Set(
        (step.initialIds.groupIds ?? []).filter((id): id is string => id !== undefined)
      )
      workspace?.tabs.forEach((tab) => tiedTabIds.add(tab.id))
      workspace?.groups.forEach((group) => tiedGroupIds.add(group.id))
      entry = {
        keys: new Set(keys),
        slice: loadedSlice.slice,
        loaded: loadedSlice.loaded,
        layout: loadedSlice.loaded.layout,
        changed: false,
        tiedTabIds,
        tiedGroupIds
      }
      keys.forEach((key) => sliceByKey.set(key, entry!))
      sliceByKey.set(step.worktreeId, entry)
      uniqueSlices.push(entry)
    }

    const activeGroupId = entry.loaded.desktopView.activeGroupIdByWorktree?.[step.worktreeId]
    for (let pass = 0; pass < 2; pass++) {
      const command = step.nextCommand(
        entry.layout.workspaces[step.worktreeId],
        activeGroupId,
        currentSession
      )
      if (!command) {
        break
      }
      if (
        command.type === 'closeTabs' &&
        step.admitClose &&
        !step.admitClose(currentSession, command)
      ) {
        break
      }
      const { tabIds, groupIds } = batchedCommandIds(command)
      const untied =
        tabIds.some((id) => {
          if (entry!.tiedTabIds.has(id)) {
            return false
          }
          if (touchedTabIds.has(id) || heldOutsideSlice(currentSession, entry!, tabShareRef(id))) {
            return true
          }
          entry!.tiedTabIds.add(id)
          return false
        }) ||
        groupIds.some((id) => {
          if (entry!.tiedGroupIds.has(id)) {
            return false
          }
          if (heldOutsideSlice(currentSession, entry!, groupShareRef(id))) {
            return true
          }
          entry!.tiedGroupIds.add(id)
          return false
        })
      if (untied) {
        applySequentialStep(step)
        break
      }
      const applied = applyLayoutCommand(entry.layout, command, batchedCommandContext())
      if (!applied.ok) {
        refused.push({ worktreeId: step.worktreeId, type: command.type, code: applied.code })
        break
      }
      if (applied.model !== entry.layout) {
        entry.layout = applied.model
        entry.changed = true
        writtenWorkspaces.add(step.worktreeId)
        for (const id of tabIds) {
          touchedTabIds.add(id)
          entry.tiedTabIds.add(id)
        }
      }
      if (!step.reopenAfterClose || command.type !== 'closeTabs') {
        break
      }
    }
  }

  flushSlices()
  if (currentSession === session) {
    return { value: refused, session: null, workspaces: new Set() }
  }
  if (
    canDirectProject &&
    currentViews === views &&
    lastCommittedWorkspaces &&
    lastCommittedKeys.length > 0
  ) {
    recordCleanCommittedSlice(currentSession, hostId, lastCommittedKeys, {
      hostId: executionHostOfPartition(hostId),
      workspaces: Object.fromEntries(lastCommittedWorkspaces),
      records: {},
      legacy: { terminalRowOwners: {} }
    })
  }
  return {
    value: refused,
    session: currentSession,
    workspaces: writtenWorkspaces,
    ...(currentViews !== views ? { views: currentViews } : {})
  }
}
