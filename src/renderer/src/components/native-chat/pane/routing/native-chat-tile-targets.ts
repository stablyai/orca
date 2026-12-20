import type { useAppStore } from '@/store'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  ShownNativeChatSurfaceEntry,
  StructuredAgentSessionTab
} from './native-chat-surface-slots'

export type NativeChatTileTarget = { worktreeId: string; homeTabId: string; paneId: string }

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
    if (!tab || !isStructuredTab(tab) || !tab.agentSessionAgent) {
      continue
    }
    if (!tab.executionHostId) {
      needsOwnerInputs = true
    }
    const owner = structuredAgentSessionOwnerForTab(state, tab)
    if (!owner) {
      continue
    }
    entries.push({
      worktreeId: target.worktreeId,
      tab: tab as StructuredAgentSessionTab,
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
