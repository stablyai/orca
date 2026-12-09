/** Apply main’s typed spawn/takeback verdicts, retaining final pane outcomes until session cleanup. */

import type { AgentLaunchPaneVerdictEvent } from '../../../../../../shared/agent-launch/contracts/agent-launch-pane-verdict'
import { applyClosedTerminalLeafNotice } from '@/components/terminal-pane/layout/close/closed-terminal-leaf-notice'
import '../../../../components/terminal-pane/layout/terminal-layout-leaf-traversal'
import { collectLayoutLeafIdsInOrder } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { useAppStore } from '@/store/index'
import { forgetAgentLaunchPanePrompt } from './agent-launch-pane-prompt'
import { settleAgentLaunchPaneStart } from './agent-launch-pane-start'
import {
  applyVerdictToUndrawnLaunchTab,
  releaseMainWrittenLaunchTab
} from './agent-launch-tab-main-written'

export function applyAgentLaunchPaneVerdict(event: AgentLaunchPaneVerdictEvent): void {
  const { worktreeId, tabId, leafId, verdict } = event
  const state = useAppStore.getState()
  const tab = state.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
  // A main-written tab this window does not draw yet keeps the verdict until it draws.
  if (!tab && applyVerdictToUndrawnLaunchTab(event)) {
    return
  }
  // Only a pane its tab says a launch laid out: a verdict never touches anything else.
  if (tab?.agentLaunchPane?.leafId !== leafId) {
    return
  }
  if (verdict.kind !== 'proceed') {
    settleAgentLaunchPaneStart(tabId, leafId, null)
  }
  const root = state.terminalLayoutsByTabId[tabId]?.root
  switch (verdict.kind) {
    case 'proceed':
      releaseMainWrittenLaunchTab(tabId)
      forgetAgentLaunchPanePrompt(tabId)
      state.setTabAgentLaunchPane(tabId, undefined)
      // An unmounted pane never attaches itself; bind its agent so the tab owns the PTY.
      if (verdict.ptyId && root && collectLayoutLeafIdsInOrder(root).includes(leafId)) {
        state.updateTabPtyId(tabId, verdict.ptyId)
        state.replaceTerminalLayoutPanePtyId(tabId, leafId, verdict.ptyId)
      }
      return
    case 'not-started':
    case 'unconfirmed': {
      if (root && !collectLayoutLeafIdsInOrder(root).includes(leafId)) {
        forgetAgentLaunchPanePrompt(tabId)
        state.setTabAgentLaunchPane(tabId, undefined)
        return
      }
      state.setTabAgentLaunchPane(tabId, { ...tab.agentLaunchPane, outcome: verdict })
      return
    }
    case 'withdrawn': {
      forgetAgentLaunchPanePrompt(tabId)
      if (releaseMainWrittenLaunchTab(tabId)) {
        state.setTabAgentLaunchPane(tabId, undefined)
        return
      }
      // The pane alone when the user split the tab while it waited; their split stays.
      if (state.terminalLayoutsByTabId[tabId]?.root?.type === 'leaf') {
        state.closeTab(tabId, {
          reason: 'cleanup',
          recordInteraction: false,
          captureRecentlyClosed: false
        })
      } else {
        state.setTabAgentLaunchPane(tabId, undefined)
        applyClosedTerminalLeafNotice(tabId, leafId, 'cleanup')
      }
    }
  }
}
