import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentChildWorkView } from '../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import {
  workflowAgentEntries,
  workflowAgentMessages,
  workflowAgentTask,
  workflowAgentViewId
} from '../../../../../shared/native-chat/transcript/subagents/native-chat-workflow-agent-view'
import { NativeChatMessageList } from '../NativeChatMessageList'
import { useStructuredSessionChildRowContext } from '../tools/tasks/use-structured-session-child-row-context'
import type { NativeChatSubagentView } from '@/lib/agent-session/navigation/native-chat-open-subagent'
import { useNativeChatWorkflowAgentTranscript } from './use-native-chat-workflow-agent-transcript'

/** Where a structured chat's workflow agents are read from. */
export type NativeChatWorkflowAgentSource = {
  sessionId: string
  target: RuntimeClientTarget
  views: readonly AgentChildWorkView[]
}

/** A workflow agent in the subagent sheet. Its rows never reach the chat's journal, so they are read
 *  from the agent's own transcript and drawn as any subagent's are. */
export function NativeChatWorkflowAgentTranscript({
  agentId,
  paneKey,
  source,
  view,
  session,
  isVisible,
  ...list
}: Pick<
  React.ComponentProps<typeof NativeChatMessageList>,
  'session' | 'expandSignal' | 'structuredAttachments' | 'runtimeContext'
> & {
  agentId: string
  paneKey: string
  source: NativeChatWorkflowAgentSource
  view: NativeChatSubagentView
  isVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const clockOffsetMs = useStructuredSessionChildRowContext(paneKey)?.hostClockOffsetMs
  const entries = useMemo(
    () => workflowAgentEntries(source.views, agentId, clockOffsetMs),
    [agentId, clockOffsetMs, source.views]
  )
  const id = workflowAgentViewId(agentId)
  const shownEntry = entries.find((entry) => entry.id === id)
  const working = shownEntry?.state === 'working'
  const read = useNativeChatWorkflowAgentTranscript({
    target: source.target,
    sessionId: source.sessionId,
    agentId,
    working,
    isVisible
  })
  const slow = useSlowRead(read.status === 'loading')
  // A working agent is re-read every poll, so only a finished one offers it.
  const retryRead =
    !working && (read.stale || read.status === 'error' || read.status === 'missing')
      ? read.retry
      : undefined
  const note =
    read.status === 'loading'
      ? !slow
        ? null
        : t('components.native-chat.subagents.loadingSteps', 'Loading its steps…')
      : read.status === 'ready'
        ? read.hasMore
          ? t('components.native-chat.subagents.earlierSteps', 'Earlier steps aren’t shown')
          : null
        : working && read.status === 'missing'
          ? t('components.native-chat.subagents.noSteps', 'No steps yet')
          : retryRead
            ? null
            : t('components.native-chat.subagents.stepsUnread', 'Its steps couldn’t be read')
  const said = useMemo(
    () => workflowAgentTask(read.messages, read.hasMore),
    [read.hasMore, read.messages]
  )
  // A transcript that outgrows one read drops its first row; what was asked stays.
  const [prompt, setPrompt] = useState(said.task)
  if (said.task !== undefined && said.task !== prompt) {
    setPrompt(said.task)
  }
  const messages = useMemo(
    () => workflowAgentMessages(agentId, entries, note ? [noteRow(note), ...said.rows] : said.rows),
    [agentId, entries, note, said.rows]
  )
  const own = useMemo(
    () => ({ ...session, messages, hasMore: false, loadingEarlier: false }),
    [messages, session]
  )
  const run = useMemo(() => {
    const found = source.views.find((candidate) =>
      candidate.workflow?.agents.some((agent) => agent.agentId === agentId)
    )
    return found?.description ?? found?.name
  }, [agentId, source.views])
  // Why it failed is already known, whatever became of its steps.
  const unread =
    read.status !== 'ready' && !(shownEntry?.state === 'failed' && shownEntry.lastMessage)
  const shown = useMemo<NativeChatSubagentView>(
    () => ({
      ...view,
      ...(unread ? { unread: true as const } : {}),
      ...(retryRead ? { retryRead } : {}),
      ...(prompt ? { prompt } : {}),
      ...(view.sheet && run ? { sheet: { ...view.sheet, run } } : {})
    }),
    [prompt, retryRead, run, unread, view]
  )
  return (
    <NativeChatMessageList
      {...list}
      session={own}
      subagentView={shown}
      isVisible={isVisible}
      isWorking={false}
    />
  )
}

/** A quick read draws its rows without first flashing that it is loading them. */
function useSlowRead(loading: boolean): boolean {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!loading) {
      return undefined
    }
    const timer = setTimeout(() => setSlow(true), 200)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [loading])
  return slow
}

const noteRow = (text: string): NativeChatMessage => ({
  id: 'workflow-agent-note',
  role: 'system',
  source: 'transcript',
  timestamp: null,
  blocks: [{ type: 'text', text }]
})
