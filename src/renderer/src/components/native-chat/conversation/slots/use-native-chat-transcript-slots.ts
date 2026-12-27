import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import {
  nativeChatMarkdownImageSources,
  nativeChatVisualMarkdownImageSources
} from '../../markdown/native-chat-markdown-image-sources'
import { useContext, useDeferredValue, useMemo, useState } from 'react'
import type { AgentSessionTurnRetryActivity } from '../../../../../../shared/agent-session/agent-session-wire'
import { nativeChatLiveLine } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import { isNativeChatRowInLiveWorkingTurn } from '../../../../../../shared/native-chat/transcript/turns/native-chat-live-turn-membership'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import { createNativeChatStreamedTranscript } from './native-chat-transcript-streamed-slots'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { useNativeChatWorkers } from '../../native-chat-workers-context'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { useResolvedAskMessageIds } from '../../bot-items/bot-item-live-read'
import { useBotRequestFoldedMail } from '../../bot-request-folded-mail'
import { NativeChatToolRunWindowContext } from '../../tools/runs/native-chat-tool-run-window-context'
import {
  NativeChatBotAnswerContext,
  useNativeChatInBotChat
} from '../../messages/rows/native-chat-bot-answer-context'
import { useNativeChatAntigravityAuth } from '../../antigravity-auth/native-chat-antigravity-auth'
import { antigravityNoticeOffersAuthRecovery } from '../../antigravity-auth/NativeChatAntigravityAuthRecovery'
import { NativeChatInSubagentSheet } from '../../subagents/native-chat-subagent-sheet-context'
import { nativeChatUsageLimitNoticeDraws } from './native-chat-usage-limit-notice-row'
import { useNativeChatOrcaStopView } from '../../messages/notices/native-chat-orca-stop-context'
import { nativeChatTranscriptUsageLimitTurnItemId } from '../../usage/native-chat-usage-limit-dock-state'
import { useUsageLimitContinueClock } from '../../usage/use-usage-limit-continue-clock'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { nativeChatShowsBotItemCards } from '#shared/native-chat/settings/native-chat-appearance-settings'
import {
  NO_LEAVING_TURNS,
  useNativeChatQuietTurnLeave
} from '../turns/use-native-chat-quiet-turn-leave'

/** Choose slots/activity together so reasoning shown by the activity line never also gets a transcript row. */

const ALWAYS_DRAW_USAGE_LIMIT = (): boolean => true

const NO_ROWS: readonly NativeChatMessage[] = []
export function useNativeChatTranscriptSlots(
  input: Omit<
    NativeChatTranscriptSlotsInput,
    'liveReasoningId' | 'workers' | 'usageLimitNoticeDraws'
  > & {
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
  }
) {
  const { line, structureMessages, agentName } = input
  const visualOwner = useContext(NativeChatVisualOwnerContext)
  const inSubagentSheet = useContext(NativeChatInSubagentSheet)
  const antigravityAuth = useNativeChatAntigravityAuth()
  const authDetection = antigravityAuth?.detection ?? null
  const authKeyAndAdc = antigravityAuth?.keyAndAdc ?? false
  const orcaStopView = useNativeChatOrcaStopView()
  const transcriptUsageLimitTurn = nativeChatTranscriptUsageLimitTurnItemId(orcaStopView)
  const hasStopView =
    orcaStopView.usageLimitCut !== undefined || orcaStopView.currentTurnItemId !== undefined
  const usageLimitCutTurnId = orcaStopView.usageLimitCut?.turnItemId
  const {
    usageLimitTurnItemId,
    currentTurnItemId,
    usageLimitContinueAt,
    usageLimitLimitedAccount
  } = orcaStopView
  const usageLimitContinueClockAt =
    usageLimitLimitedAccount === undefined &&
    usageLimitContinueAt !== undefined &&
    Number.isFinite(usageLimitContinueAt)
      ? usageLimitContinueAt
      : undefined
  const usageLimitContinueReady = useUsageLimitContinueClock(usageLimitContinueClockAt)
  // Subagent sheets have no dock card of their own, so keep their usage-limit rows visible.
  const usageLimitNoticeDraws = useMemo<((message: NativeChatMessage) => boolean) | undefined>(
    () =>
      inSubagentSheet
        ? ALWAYS_DRAW_USAGE_LIMIT
        : nativeChatUsageLimitNoticeDraws(
            transcriptUsageLimitTurn,
            authDetection
              ? (block) =>
                  antigravityNoticeOffersAuthRecovery(
                    { detection: authDetection, keyAndAdc: authKeyAndAdc },
                    agentName,
                    block,
                    hasStopView
                      ? {
                          usageLimitCut:
                            usageLimitCutTurnId !== undefined
                              ? { turnItemId: usageLimitCutTurnId }
                              : null,
                          usageLimitTurnItemId,
                          currentTurnItemId,
                          usageLimitContinueAt,
                          usageLimitLimitedAccount
                        }
                      : undefined,
                    usageLimitContinueReady && usageLimitContinueClockAt !== undefined
                      ? usageLimitContinueClockAt
                      : undefined
                  )
              : undefined
          ),
    [
      inSubagentSheet,
      transcriptUsageLimitTurn,
      authDetection,
      authKeyAndAdc,
      agentName,
      hasStopView,
      usageLimitCutTurnId,
      usageLimitTurnItemId,
      currentTurnItemId,
      usageLimitContinueAt,
      usageLimitLimitedAccount,
      usageLimitContinueReady,
      usageLimitContinueClockAt
    ]
  )
  const workers = useNativeChatWorkers()
  const botChat = useNativeChatInBotChat()
  const itemCards =
    useAppStoreKey('settings', nativeChatShowsBotItemCards) && botChat && !inSubagentSheet
  const chatBot = useBotForChat(botChat ? visualOwner : null)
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
    expandedTurnKeys,
    isWorking,
    queueSendsNext,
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
  const resolvedAskMessageIds = useResolvedAskMessageIds(botChat, chatBot, structureRows)
  const liveTurnRows = useMemo(
    () => liveTurnRowsForReasoning(structureRows, turnKeys, liveTurnKey, working, unresolvedRowIds),
    [structureRows, turnKeys, liveTurnKey, working, unresolvedRowIds]
  )
  const liveTurnMessages = liveTurnRows.length ? messages : liveTurnRows
  const liveReasoningMessages =
    draws && thinking && !stopping && retry === null ? liveTurnMessages : NO_ROWS
  const liveLine = useMemo(
    () =>
      !draws
        ? null
        : nativeChatLiveLine({
            draws,
            thinking,
            stopping,
            activityText,
            retry,
            waitingFor,
            delivering,
            messages: liveReasoningMessages,
            inLiveWorkingTurn: (index) =>
              isNativeChatRowInLiveWorkingTurn(
                turnKeys[index],
                liveTurnKey,
                working,
                unresolvedRowIds?.has(liveReasoningMessages[index]!.id)
              )
          }),
    [
      activityText,
      retry,
      waitingFor,
      delivering,
      draws,
      liveReasoningMessages,
      liveTurnKey,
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
      expandedTurnKeys,
      isWorking,
      queueSendsNext,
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
      resolvedAskMessageIds,
      timedRows: botChat ? timedRows : undefined,
      itemCards
    }),
    [
      itemCards,
      botAnswers,
      botChat,
      unfoldedForFind,
      inSubagentSheet,
      foldedRequestMail,
      resolvedAskMessageIds,
      timedRows,
      leavingTurnKeys,
      usageLimitNoticeDraws,
      workers,
      expandedTurnKeys,
      imageSources,
      forkOffer,
      isWorking,
      queueSendsNext,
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
  const { slots, forkPoint, quietTurnKeys, foldedTurnOf } = useMemo(
    () => streamedTranscript(buildInput, saved, messages),
    [streamedTranscript, buildInput, saved, messages]
  )
  useNativeChatQuietTurnLeave({
    quietTurnKeys,
    liveTurnKey,
    working: isWorking || lifecycleWorking,
    leaving: leavingTurnKeys,
    setLeaving: setLeavingTurnKeys
  })
  return { slots, foldedTurnOf, forkPoint, liveLine, botChat, unfoldedForFind, itemCards }
}

function liveTurnRowsForReasoning(
  structureRows: readonly NativeChatMessage[],
  turnKeys: NativeChatTranscriptSlotsInput['turnKeys'],
  liveTurnKey: string | undefined,
  working: boolean,
  unresolvedRowIds: ReadonlySet<string> | undefined
): readonly NativeChatMessage[] {
  return working &&
    structureRows.some((message, index) =>
      isNativeChatRowInLiveWorkingTurn(
        turnKeys[index],
        liveTurnKey,
        working,
        unresolvedRowIds?.has(message.id)
      )
    )
    ? structureRows
    : NO_ROWS
}
