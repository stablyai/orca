import { useAppStore } from '@/store'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { useTerminalTabActivity } from '@/components/tab-bar/terminal-tabs/use-terminal-tab-activity'
import { terminalTabActivityToAgentDotState } from '@/components/tab-bar/terminal-tabs/terminal-tab-activity-status'
import { chatPaneAddressTabId } from '../../../../shared/agent-session/view/chat-pane-address'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'

export function ChatSplitPaneStatus({ tab }: { tab: Tab }): React.JSX.Element {
  const terminal = useAppStore((state) =>
    tab.contentType === 'terminal'
      ? state.tabsByWorktree[tab.worktreeId]?.find((entry) => entry.id === tab.entityId)
      : undefined
  )
  const { activityStatus, programProgress } = useTerminalTabActivity({
    id: tab.contentType === 'agent-session' ? chatPaneAddressTabId(tab.entityId) : tab.entityId,
    title: terminal?.title ?? '',
    launchAgent: terminal?.launchAgent
  })
  const state =
    activityStatus === 'done'
      ? 'done'
      : (terminalTabActivityToAgentDotState(activityStatus) ?? 'idle')
  return (
    <span
      className="inline-flex size-5 shrink-0 items-center justify-center"
      data-chat-split-pane-status={activityStatus}
    >
      <AgentStateDot state={state} size="md" progress={programProgress} />
    </span>
  )
}
