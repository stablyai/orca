import type { LaunchAgentInNewTabResult } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import { nameForkedStructuredChat } from '@/runtime/native-chat/naming/structured-chat-fork-name'
import { setWebRuntimeTabProps } from '@/runtime/hosted-terminals/actions/web-runtime-tab-properties'
import { getFirstTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { useAppStore } from '@/store/index'

/** A terminal tab this window or its host opened takes the name; a chat saves it as its own name once created. */
export function nameAgentSessionContinuation(
  result: NonNullable<LaunchAgentInNewTabResult>,
  name: string,
  worktreeId: string,
  executionHostId: string | undefined
): void {
  const nameTab = (tabId: string) =>
    useAppStore.getState().setTabCustomTitle(tabId, name, { recordInteraction: false })
  if (result.surface.kind === 'local-terminal') {
    nameTab(result.surface.tabId)
    return
  }
  // A host-run terminal is named through its host; a mirror not here yet is named there directly, and the
  // host republishes the name. A failed launch reported itself.
  void result.terminalCompletion
    ?.then(({ tabId }) => {
      if (!tabId) {
        return
      }
      if (getFirstTerminalTabOwnerWorktreeId(useAppStore.getState().tabsByWorktree, tabId)) {
        nameTab(tabId)
      } else {
        setWebRuntimeTabProps({ worktreeId, tabId, customTitle: name })
      }
    })
    .catch(() => {})
  void result.structuredSettlement?.then((settled) => {
    if (settled.kind === 'structured' && executionHostId) {
      void nameForkedStructuredChat(executionHostId, settled.sessionId, name)
    }
  })
}
