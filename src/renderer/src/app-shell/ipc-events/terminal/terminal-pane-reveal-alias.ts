import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/chat-pane-address'
import type { TerminalPaneRevealTarget } from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import {
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'

/** Map paired-host reveal targets to the tab IDs this window shows. */
export function windowRevealTarget(
  target: TerminalPaneRevealTarget,
  runtimeEnvironmentId: string | null | undefined
): { target: TerminalPaneRevealTarget; chat: boolean } {
  if (target.tabId.startsWith('agent-session:')) {
    return {
      target: {
        ...target,
        tabId: structuredAgentSessionTabId(target.tabId.slice('agent-session:'.length))
      },
      chat: true
    }
  }
  return {
    target:
      runtimeEnvironmentId && !isWebTerminalSurfaceTabId(target.tabId)
        ? { ...target, tabId: toWebTerminalSurfaceTabId(target.tabId) }
        : target,
    chat: false
  }
}
