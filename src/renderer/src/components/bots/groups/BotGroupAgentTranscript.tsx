import { useState } from 'react'
import { workflowAgentIdOfView } from '#shared/native-chat/transcript/subagents/native-chat-workflow-agent-view'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { NativeChatMessageList } from '../../native-chat/NativeChatMessageList'
import { useStructuredChatLiveSession } from '../../native-chat/session/structured/use-structured-chat-live-session'
import { NativeChatWorkflowAgentTranscript } from '../../native-chat/subagents/NativeChatWorkflowAgentTranscript'
import type { BotGroupSession } from './BotGroupSessionReader'

export default function BotGroupAgentTranscript({
  controller,
  sessionId,
  target,
  agentId,
  onClose
}: {
  controller: BotGroupSession
  sessionId: string
  target: RuntimeClientTarget
  agentId: string
  onClose: () => void
}) {
  const [shown, setShown] = useState(agentId)
  const session = useStructuredChatLiveSession(
    controller,
    controller.status === 'loading' ? 'reading' : 'known',
    sessionId,
    controller.agent,
    false
  )
  const view = {
    agentId: shown,
    open: (id: string | null) => (id === null ? onClose() : setShown(id))
  }
  const workflow = workflowAgentIdOfView(shown)
  const { children, finishedRuns } = controller.backgroundTasks
  return (
    <div className="flex h-[50vh] min-h-0 flex-col">
      {workflow !== null ? (
        <NativeChatWorkflowAgentTranscript
          agentId={workflow}
          paneKey={chatPaneKey(sessionId)}
          source={{ sessionId, target, views: [...(children ?? []), ...(finishedRuns ?? [])] }}
          session={session}
          view={view}
          isVisible
          expandSignal={false}
        />
      ) : (
        <NativeChatMessageList
          session={session}
          journalItems={controller.journalItems}
          journalSubmissions={controller.submissions}
          subagentRoster={controller.subagentRoster}
          subagentView={view}
          isVisible
          isWorking={false}
          expandSignal={false}
        />
      )}
    </div>
  )
}
