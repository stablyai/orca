import type { useAppStore } from '@/store'
import { workspaceIsProvenLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  ShownNativeChatSurfaceEntry,
  StructuredAgentSessionTab
} from './native-chat-surface-slots'

function isStructuredAgentSessionTab(tab: Tab): tab is StructuredAgentSessionTab {
  return isStructuredTab(tab) && Boolean(tab.agentSessionAgent)
}

export type NativeChatTileTarget = {
  worktreeId: string
  homeTabId: string
  paneId: string
  hostId: ExecutionHostId
}

export function resolveTileEntries(
  state: ReturnType<typeof useAppStore.getState>,
  targets: readonly NativeChatTileTarget[],
  tabs: readonly (readonly Tab[])[],
  focusedPaneId: string | null
): { entries: ShownNativeChatSurfaceEntry[]; needsOwnerInputs: boolean } {
  const entries: ShownNativeChatSurfaceEntry[] = []
  let needsOwnerInputs = false
  for (let index = 0; index < targets.length; index += 1) {
    const target = targets[index]!
    let tab: Tab | undefined
    for (const candidate of tabs[index]!) {
      if (candidate.id === target.homeTabId) {
        tab = candidate
        break
      }
    }
    if (!tab || !isStructuredAgentSessionTab(tab)) {
      continue
    }
    if (!tab.executionHostId) {
      needsOwnerInputs = true
      if (
        target.hostId !== LOCAL_EXECUTION_HOST_ID ||
        !workspaceIsProvenLocal(state, target.worktreeId)
      ) {
        continue
      }
    } else if (tab.executionHostId !== target.hostId) {
      continue
    }
    const owner = target.hostId
    entries.push({
      worktreeId: target.worktreeId,
      tab,
      groupId: tab.groupId,
      tilePaneId: target.paneId,
      owner,
      isActive: true,
      isFocusedGroup: target.paneId === focusedPaneId,
      preparingHandoff: false,
      hasSplitGroups: true,
      handoffId: null
    })
  }
  return { entries, needsOwnerInputs }
}

export function sameNativeChatTileTargets(
  a: readonly NativeChatTileTarget[],
  b: readonly NativeChatTileTarget[],
  aTabs: readonly (readonly Tab[])[],
  bTabs: readonly (readonly Tab[])[]
): boolean {
  return (
    a.length === b.length &&
    a.every((target, index) => {
      const old = b[index]!
      return (
        target.worktreeId === old.worktreeId &&
        target.homeTabId === old.homeTabId &&
        target.paneId === old.paneId &&
        target.hostId === old.hostId &&
        aTabs[index] === bTabs[index]
      )
    })
  )
}

export function mergeTileHandoffEntries(
  entries: ShownNativeChatSurfaceEntry[],
  handoffs: readonly ShownNativeChatSurfaceEntry[]
): void {
  for (const handoff of handoffs) {
    const index = entries.findIndex(
      (entry) =>
        entry.worktreeId === handoff.worktreeId &&
        entry.tab.id === handoff.tab.id &&
        entry.owner === handoff.owner
    )
    if (index === -1) {
      entries.push(handoff)
    } else {
      entries[index] = { ...entries[index]!, preparingHandoff: true, handoffId: handoff.handoffId }
    }
  }
}
