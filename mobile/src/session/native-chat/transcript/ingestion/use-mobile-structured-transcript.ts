import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  agentSessionContextClearOutstanding,
  latestAgentSessionContextClearSequence
} from '#shared/agent-session/conversation-context/agent-session-context-clear'
import {
  noteStreamedTextDerivation,
  rowsBesideStreamedText,
  streamedRowsFromFloor
} from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import type { StructuredAgentSessionState } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { StructuredAgentSessionOptimisticMessage } from '#shared/agent-session/view/structured-agent-session-message-projection'
import { createStructuredAgentSessionMessageProjection } from '#shared/agent-session/view/structured-agent-session-message-stream'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { withNativeChatCutTurnNotices } from '#shared/native-chat/transcript/turns/native-chat-cut-turn-notice'
import { omitNativeChatThreadGoalRows } from '#shared/native-chat/transcript/turns/native-chat-thread-goal-rows'
import { createStructuredQuestionProjection } from '#shared/native-chat/transcript/messages/structured-agent-question-projection'
import { projectStructuredAgentStartItem } from '#shared/native-chat/transcript/messages/structured-agent-start-projection'
import {
  projectAutomationRunNotStartedItem,
  projectAutomationSavedItem,
  projectBotItemNoteItem
} from '#shared/structured-automation-saved-projection'
import { useMobileStructuredSubagentRows } from '../../agent-session/use-mobile-structured-subagent-rows'

const mobileStructuredTranscript = createStructuredQuestionProjection(
  (item) =>
    projectAutomationRunNotStartedItem(item) ??
    projectAutomationSavedItem(item) ??
    projectBotItemNoteItem(item) ??
    projectStructuredAgentStartItem(item)
)

/** The chat's transcript rows, its messages with this phone's sends in flight, and the prompts they resolved.
 * From this phone's /clear press until its divider lands, the rows drawn at the press stay hidden:
 * the host stops the old agent before it writes the divider. */
export function useMobileStructuredTranscript(
  agent: string | null,
  state: Pick<StructuredAgentSessionState, 'epoch' | 'items' | 'submissions' | 'subagentRoster'>,
  optimistic: readonly StructuredAgentSessionOptimisticMessage[],
  sessionKey: string
) {
  const [clearSent, setClearSent] = useState<{
    sessionKey: string
    epoch: string | null
    tail: number
  } | null>(null)
  // The newest row the last commit drew: the rows a press hides.
  const tail = state.items.at(-1)?.sequence ?? 0
  const drawnTail = useRef(tail)
  useEffect(() => {
    drawnTail.current = tail
  }, [tail])
  const onClearSent = useCallback(() => {
    const sent = { sessionKey, epoch: state.epoch, tail: drawnTail.current }
    setClearSent(sent)
    return () => setClearSent((current) => (current === sent ? null : current))
  }, [sessionKey, state.epoch])
  // A rewind's new epoch restarts sequences, so the press's rows are not in it.
  const clearSentTail =
    clearSent?.sessionKey === sessionKey && clearSent.epoch === state.epoch ? clearSent.tail : null
  const structure = rowsBesideStreamedText(state.items)
  const latestClear = useMemo(() => latestAgentSessionContextClearSequence(structure), [structure])
  const clearing = agentSessionContextClearOutstanding(state.items, latestClear, clearSentTail)
  // Retire a press that hides nothing (its divider landed, or its rows left), so a later trim cannot re-arm it.
  if (clearSent?.sessionKey === sessionKey && !clearing) {
    setClearSent(null)
  }
  const floor = clearing ? clearSentTail + 1 : latestClear
  const transcriptItems = useMemo(
    () =>
      withNativeChatCutTurnNotices(streamedRowsFromFloor(state.items, floor), {
        agentName: agent ? (tuiAgentDisplayName(agent) ?? agent) : undefined
      }),
    [agent, floor, state.items]
  )
  const projectMessages = useMemo(
    () => createStructuredAgentSessionMessageProjection(mobileStructuredTranscript.messages),
    []
  )
  const questionTranscript = useMemo(() => mobileStructuredTranscript.stream(), [])
  const messages = useMemo(() => {
    const projected = projectMessages(transcriptItems, optimistic, state.submissions)
    return noteStreamedTextDerivation(
      projectMessages,
      projected,
      [],
      // The composer has a separate goal strip.
      omitNativeChatThreadGoalRows(projected)
    )
  }, [transcriptItems, optimistic, state.submissions, projectMessages])
  const turnJournal = useMemo(
    () => ({ items: transcriptItems, submissions: state.submissions }),
    [transcriptItems, state.submissions]
  )
  const subagentRows = useMobileStructuredSubagentRows(agent, messages, turnJournal)
  return {
    clearing,
    onClearSent,
    transcriptItems,
    messages,
    // Passed through whole to the session's contract.
    subagents: { subagentRows, subagentRoster: state.subagentRoster },
    receipts: questionTranscript(transcriptItems).receipts
  }
}
