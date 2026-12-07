import { NativeChatVisualOwnerContext } from '../../media/visuals/native-chat-visual-owner'
import {
  nativeChatMarkdownImageSources,
  nativeChatVisualMarkdownImageSources
} from '../../markdown/native-chat-markdown-image-sources'
import { useContext, useDeferredValue, useMemo, useState } from 'react'
import type { AgentSessionTurnRetryActivity } from '../../../../../../shared/agent-session/agent-session-wire'
import {
  nativeChatLiveLine,
  type NativeChatLiveLine
} from '../../../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import { isNativeChatRowInLiveWorkingTurn } from '../../../../../../shared/native-chat/transcript/turns/native-chat-live-turn-membership'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'
import type { NativeChatSideChatForkPoint } from '../../messages/actions/native-chat-side-chat-fork-point'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import { createNativeChatStreamedTranscript } from './native-chat-transcript-streamed-slots'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { useNativeChatWorkers } from '../../native-chat-workers-context'
import { useBotRequestFoldedMail } from '../../bot-request-folded-mail'
import { NativeChatToolRunWindowContext } from '../../tools/runs/native-chat-tool-run-window-context'
import {
  NativeChatBotAnswerContext,
  useNativeChatInBotChat
} from '../../messages/rows/native-chat-bot-answer-context'
import { NativeChatInSubagentSheet } from '../../subagents/native-chat-subagent-sheet-context'
import { useNativeChatExpandedTurns } from '../../messages/disclosure/use-native-chat-expanded-turns'
import { useNativeChatHeadTrack, useNativeChatHeldOpenBuild } from './use-native-chat-head-track'
import { useNativeChatUsageLimitNoticeDraws } from './use-native-chat-usage-limit-notice-draws'
import {
  NO_LEAVING_TURNS,
  useNativeChatQuietTurnLeave
} from '../turns/use-native-chat-quiet-turn-leave'

/** Choose slots/activity together so reasoning shown by the activity line never also gets a transcript row. */

const NO_ROWS: readonly NativeChatMessage[] = []
export function useNativeChatTranscriptSlots({
  line,
  structureMessages,
  agentName,
  transcriptKey,
  paging,
  ...input
}: Omit<
  NativeChatTranscriptSlotsInput,
  'liveReasoningId' | 'workers' | 'usageLimitNoticeDraws' | 'expandedTurnKeys'
> & {
  /** Whose transcript this is: keys the reader's expanded turns, which also receive turns an
   *  older page would have folded while the reader was looking at their work. */
  transcriptKey: string
  /** The older-history generation (changing it, or the transcript, starts over), and how many
   *  older-history pages (including the mount prefetch) added rows. */
  paging?: { generation: number; pages: number }
  /** `messages` as of their last change other than a streaming reply's text, row for row. */
  structureMessages?: readonly NativeChatMessage[]
  agentName?: string
  line: {
    /** The row drawn under the transcript, if any. */
    tailRow: 'awaiting-input' | 'activity' | null
    thinking: boolean
    stopping?: boolean
    activityText?: string | null
    retry?: AgentSessionTurnRetryActivity | null
    waitingFor?: string | null
    delivering?: boolean
  }
}): {
  slots: NativeChatTranscriptSlot[]
  forkPoint: NativeChatSideChatForkPoint | null
  liveLine: NativeChatLiveLine | null
  botChat: boolean
  unfoldedForFind: boolean
  /** The reader's own expanded turns, and their toggle. */
  expandedTurnIds: ReadonlySet<string>
  toggleExpandedTurn: (turnKey: string) => void
} {
  const [expandedTurnKeys, toggleExpandedTurn, setExpandedTurnKeys] =
    useNativeChatExpandedTurns(transcriptKey)
  const visualOwner = useContext(NativeChatVisualOwnerContext)
  const inSubagentSheet = useContext(NativeChatInSubagentSheet)
  const usageLimitNoticeDraws = useNativeChatUsageLimitNoticeDraws(agentName, inSubagentSheet)
  const workers = useNativeChatWorkers()
  const botChat = useNativeChatInBotChat()
  const botAnswers = useContext(NativeChatBotAnswerContext) || botChat
  const { findActive } = useContext(NativeChatToolRunWindowContext)
  const unfoldedForFind = useDeferredValue(botChat && findActive, false)
  const imageSources = visualOwner
    ? nativeChatVisualMarkdownImageSources
    : nativeChatMarkdownImageSources
  const {
    messages,
    unresolvedRowIds,
    typography,
    turnKeys,
    liveTurnKey,
    receipts,
    turnStatuses,
    turnDiffs,
    openedPullRequests,
    isWorking,
    lifecycleWorking,
    subagentHeads,
    forkOffer,
    timedRows
  } = input
  const {
    tailRow,
    thinking,
    stopping = false,
    activityText,
    retry = null,
    waitingFor,
    delivering
  } = line
  const draws = tailRow === 'activity'
  const working = isWorking || lifecycleWorking
  // Which rows are in the live turn is structure: found once per save, not per streamed frame.
  const structureRows = structureMessages?.length === messages.length ? structureMessages : messages
  const foldedRequestMail = useBotRequestFoldedMail(botChat ? structureRows : undefined)
  const liveTurnHasRows = useMemo(
    () =>
      structureRows.some((message, index) =>
        isNativeChatRowInLiveWorkingTurn(
          turnKeys[index],
          liveTurnKey,
          working,
          unresolvedRowIds?.has(message.id)
        )
      ),
    [structureRows, turnKeys, liveTurnKey, working, unresolvedRowIds]
  )
  const liveLine = useMemo(
    () =>
      nativeChatLiveLine({
        draws,
        thinking,
        stopping,
        activityText,
        retry,
        waitingFor,
        delivering,
        messages: liveTurnHasRows ? messages : NO_ROWS,
        inLiveWorkingTurn: (index) =>
          isNativeChatRowInLiveWorkingTurn(
            turnKeys[index],
            liveTurnKey,
            working,
            unresolvedRowIds?.has(messages[index]!.id)
          )
      }),
    [
      activityText,
      retry,
      waitingFor,
      delivering,
      draws,
      liveTurnHasRows,
      liveTurnKey,
      messages,
      stopping,
      thinking,
      turnKeys,
      unresolvedRowIds,
      working
    ]
  )
  const liveReasoningId = liveLine?.reasoning?.message.id ?? null
  const [leavingTurnKeys, setLeavingTurnKeys] = useState(NO_LEAVING_TURNS)
  // Built from the saved rows, so a live window that only grows a reply rebuilds no structure.
  const saved = structureRows
  const track = useNativeChatHeadTrack(
    {
      transcript: paging === undefined ? undefined : transcriptKey,
      generation: paging?.generation,
      pages: paging?.pages ?? 0
    },
    expandedTurnKeys
  )
  const { drawnExpandedTurnKeys } = track
  const buildInput = useMemo(
    () => ({
      imageSources,
      unresolvedRowIds,
      typography,
      turnKeys,
      liveTurnKey,
      receipts,
      turnStatuses,
      turnDiffs,
      openedPullRequests,
      expandedTurnKeys: drawnExpandedTurnKeys,
      isWorking,
      lifecycleWorking,
      subagentHeads,
      liveReasoningId,
      forkOffer,
      workers,
      leavingTurnKeys,
      botAnswers,
      botChat,
      usageLimitNoticeDraws,
      unfoldBotUpdates: unfoldedForFind,
      inSubagentSheet,
      foldedRequestMail,
      timedRows: botChat ? timedRows : undefined
    }),
    [
      botAnswers,
      botChat,
      unfoldedForFind,
      inSubagentSheet,
      foldedRequestMail,
      timedRows,
      leavingTurnKeys,
      usageLimitNoticeDraws,
      workers,
      drawnExpandedTurnKeys,
      imageSources,
      forkOffer,
      isWorking,
      lifecycleWorking,
      liveReasoningId,
      liveTurnKey,
      openedPullRequests,
      receipts,
      subagentHeads,
      turnDiffs,
      turnKeys,
      turnStatuses,
      typography,
      unresolvedRowIds
    ]
  )
  const [streamedTranscript] = useState(createNativeChatStreamedTranscript)
  const built = useMemo(
    () => streamedTranscript(buildInput, saved, messages),
    [streamedTranscript, buildInput, saved, messages]
  )
  const { slots, forkPoint, quietTurnKeys } = useNativeChatHeldOpenBuild(track, {
    built,
    rebuild: (expanded) =>
      streamedTranscript({ ...buildInput, expandedTurnKeys: expanded }, saved, messages),
    messages,
    saved,
    turnKeys,
    expandedTurnKeys,
    setExpandedTurnKeys
  })
  useNativeChatQuietTurnLeave({
    quietTurnKeys,
    liveTurnKey,
    working: isWorking || lifecycleWorking,
    leaving: leavingTurnKeys,
    setLeaving: setLeavingTurnKeys
  })
  return {
    slots,
    forkPoint,
    liveLine,
    botChat,
    unfoldedForFind,
    expandedTurnIds: expandedTurnKeys,
    toggleExpandedTurn
  }
}
