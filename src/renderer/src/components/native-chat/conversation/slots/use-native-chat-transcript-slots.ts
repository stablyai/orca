import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import {
  nativeChatMarkdownImageSources,
  nativeChatVisualMarkdownImageSources
} from '../../markdown/native-chat-markdown-image-sources'
import {
  useCallback,
  useContext,
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useState
} from 'react'
import type { AgentSessionTurnRetryActivity } from '#shared/agent-session/agent-session-wire'
import { nativeChatPauseReasoning } from '#shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import {
  NATIVE_CHAT_LIVE_LINE_SPACE,
  nativeChatLiveLine,
  type NativeChatLiveLine
} from '#shared/native-chat/transcript/row-content/native-chat-live-line'
import { useShallow } from '@/store/shallow'
import {
  isNativeChatThoughtHeadline,
  nativeChatLiveLineYields,
  nativeChatLiveTail,
  type NativeChatLiveTail
} from '#shared/native-chat/tools/native-chat-live-step'
import { isNativeChatRowInLiveWorkingTurn } from '#shared/native-chat/transcript/turns/native-chat-live-turn-membership'
import { useNativeChatLiveStep } from './native-chat-transcript-tail-row'
import {
  createPaintedSuffixCut,
  nativeChatReanchoredExpanded,
  nativeChatResolvePaintedCut,
  type NativeChatTranscriptSlotsInput
} from './native-chat-transcript-input'
import { useNativeChatFoldedCutTurn } from './use-native-chat-folded-cut-turn'
import { createNativeChatStreamedTranscript } from './native-chat-transcript-streamed-slots'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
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
import { useNativeChatMcpAppShown } from '../../mcp-apps/native-chat-mcp-app-visibility'
import { NativeChatInSubagentSheet } from '../../subagents/native-chat-subagent-sheet-context'
import { nativeChatUsageLimitNoticeDraws } from './native-chat-usage-limit-notice-row'
import { useNativeChatOrcaStopView } from '../../messages/notices/native-chat-orca-stop-context'
import { nativeChatTranscriptUsageLimitTurnItemId } from '../../usage/native-chat-usage-limit-dock-state'
import { useUsageLimitContinueClock } from '../../usage/use-usage-limit-continue-clock'
import {
  NO_LEAVING_TURNS,
  createNativeChatTurnWatch,
  useNativeChatQuietTurnLeave
} from '../turns/use-native-chat-quiet-turn-leave'

/** Choose slots/activity together so reasoning shown by the activity line never also gets a transcript row. */

const NO_ROWS: readonly NativeChatMessage[] = []
const NOT_WORKING: NativeChatLiveTail = { kind: 'quiet', thoughts: [] }
const NO_THOUGHTS: readonly number[] = []
const NO_THOUGHT_IDS: readonly string[] = []

const ALWAYS_DRAW_USAGE_LIMIT = (): boolean => true

export function useNativeChatTranscriptSlots(
  input: Omit<
    NativeChatTranscriptSlotsInput & Parameters<typeof useNativeChatLiveStep>[1],
    'liveThoughtIds' | 'workers' | 'usageLimitNoticeDraws' | 'heldUp' | 'showsMcpApp' | 'paintedCut'
  > & {
    /** `messages` as of their last change other than a streaming reply's text, row for row. */
    structureMessages?: readonly NativeChatMessage[]
    session: {
      agent: string
      readPhase: string
      readCurrent?: boolean
      transcriptIdentity?: string
      olderHistoryGeneration: number
    }
    /** Pages above the loaded rows remain. */
    hasOlder: boolean
    isVisible?: boolean
    botHome?: { firstScreen: unknown }
    loadedMessageIds?: ReadonlySet<string>
    onToggleExpandedTurn?: (turnKey: string) => void
    /** The live turn is over, and only drawn as working until it folds. */
    turnEnded: boolean
    line: {
      /** The row drawn under the transcript, if any. */
      tailRow: 'awaiting-input' | 'activity' | null
      stopping?: boolean
      activityText?: string | null
      retry?: AgentSessionTurnRetryActivity | null
      waitingFor?: string | null
      delivering?: boolean
    }
  }
) {
  const { line, structureMessages, session, isVisible, botHome } = input
  const agentName = session.agent
  const visitKey = [
    input.transcriptKey,
    session.transcriptIdentity,
    session.olderHistoryGeneration
  ].join(':')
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
  const showsMcpApp = useNativeChatMcpAppShown()
  const botChat = useNativeChatInBotChat()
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
    partialTurnKey,
    loadedMessageIds,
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
  const { foldedCutTurnKey, showCutTurn } = useNativeChatFoldedCutTurn(
    input,
    input.journalItems?.[0]?.sequence
  )
  const { tailRow, stopping = false, activityText, retry = null, waitingFor, delivering } = line
  const working = isWorking || lifecycleWorking
  // Which rows are in the live turn is structure: found once per save, not per streamed frame.
  const structureRows = structureMessages?.length === messages.length ? structureMessages : messages
  const [paintedSuffix] = useState(createPaintedSuffixCut)
  const paintedCut = useMemo(() => {
    const cut = paintedSuffix.read(visitKey, loadedMessageIds)
    return nativeChatResolvePaintedCut(structureRows, turnKeys, cut)
  }, [paintedSuffix, visitKey, structureRows, turnKeys, loadedMessageIds])
  const foldedRequestMail = useBotRequestFoldedMail(botChat ? structureRows : undefined)
  const resolvedAskMessageIds = useResolvedAskMessageIds(botChat, chatBot, structureRows)
  const liveTail = useMemo(() => {
    const inLiveTurn = (index: number) =>
      isNativeChatRowInLiveWorkingTurn(
        turnKeys[index],
        liveTurnKey,
        working,
        unresolvedRowIds?.has(structureRows[index]!.id)
      )
    return working ? nativeChatLiveTail(structureRows, inLiveTurn) : NOT_WORKING
  }, [structureRows, turnKeys, liveTurnKey, working, unresolvedRowIds])
  const newest = liveTail.kind === 'quiet' ? liveTail.thoughts.at(-1) : undefined
  const thinking = newest !== undefined && structureRows[newest]!.state !== 'completed'
  const heldUp =
    retry !== null ||
    (Boolean(activityText) && !isNativeChatThoughtHeadline(thinking, activityText))
  const seenStep = useNativeChatLiveStep(liveTail, {
    transcriptKey: input.transcriptKey,
    liveTurnKey,
    journalItems: input.journalItems,
    hostClockOffsetMs: input.hostClockOffsetMs,
    heldUp,
    openThoughtId: thinking ? structureRows[newest]!.id : undefined,
    readCurrent: session.readCurrent
  })
  const pauseDraws =
    tailRow === 'activity' && !input.turnEnded && !stopping && !heldUp && !waitingFor
  const pauseThoughtId = newest === undefined ? undefined : structureRows[newest]!.id
  const liveStep = useMemo(
    () => ({
      ...seenStep,
      pause:
        pauseDraws && seenStep.pause ? { ...seenStep.pause, thoughtId: pauseThoughtId } : undefined
    }),
    [seenStep, pauseDraws, pauseThoughtId]
  )
  const { shownPauses } = liveStep
  const startedAt = liveStep.previousPauseStart ?? liveStep.startedAt
  // A retry started the clock over, so what ended before it stands as a pause of its own.
  const pause = useMemo(() => {
    const sharesClock = ({ id, state }: NativeChatMessage): boolean =>
      state === 'running' || (shownPauses.get(id)?.startedAt ?? startedAt) === startedAt
    return liveTail.kind === 'quiet'
      ? liveTail.thoughts.filter((index) => sharesClock(structureRows[index]!))
      : NO_THOUGHTS
  }, [liveTail, shownPauses, startedAt, structureRows])
  const draws =
    tailRow === 'activity' &&
    (liveStep.previousPauseStart !== undefined ||
      !nativeChatLiveLineYields({ ...line, thinking }, liveTail))
  // Their words can grow between saves; nothing else of the transcript is read here.
  const thoughtRows = pause.length > 0 ? messages : NO_ROWS
  const [turnWatch] = useState(createNativeChatTurnWatch)
  const stepLine = useMemo(
    () =>
      !draws
        ? null
        : nativeChatLiveLine({
            draws,
            space: liveStep.endedCallSeconds !== undefined,
            thinking,
            stopping,
            activityText,
            retry,
            waitingFor,
            delivering,
            startedAt,
            reasoning: () => nativeChatPauseReasoning(pause.map((index) => thoughtRows[index]!))
          }),
    [
      activityText,
      retry,
      waitingFor,
      delivering,
      draws,
      liveStep.endedCallSeconds,
      pause,
      startedAt,
      stopping,
      thinking,
      thoughtRows
    ]
  )
  // An ended turn's bar says how it ended, so its line goes at once; one that fades out takes it along.
  const held = input.turnEnded ? turnWatch.read() : null
  const liveLine = input.turnEnded ? null : stepLine
  const liveThoughtIds = useShallow(
    (shown: NativeChatLiveLine | null) => shown?.reasoning?.rowIds ?? NO_THOUGHT_IDS
  )(liveLine)
  const [leavingTurns, setLeavingTurns] = useState(NO_LEAVING_TURNS)
  const reanchoredExpanded = useMemo(
    () => nativeChatReanchoredExpanded(expandedTurnKeys, paintedCut),
    [expandedTurnKeys, paintedCut]
  )
  const effectiveExpandedTurnKeys = useMemo(
    () =>
      reanchoredExpanded ? new Set([...expandedTurnKeys, reanchoredExpanded.to]) : expandedTurnKeys,
    [expandedTurnKeys, reanchoredExpanded]
  )
  const { onToggleExpandedTurn } = input
  const toggleExpandedTurn = useCallback(
    (key: string) =>
      onToggleExpandedTurn?.(reanchoredExpanded?.to === key ? reanchoredExpanded.from : key),
    [reanchoredExpanded, onToggleExpandedTurn]
  )
  const buildInput = useMemo(
    () => ({
      imageSources,
      unresolvedRowIds,
      typography,
      turnKeys,
      partialTurnKey,
      paintedCut,
      cutTurnKey: foldedCutTurnKey,
      liveTurnKey,
      receipts,
      turnStatuses,
      turnDiffs,
      openedPullRequests,
      expandedTurnKeys: effectiveExpandedTurnKeys,
      isWorking,
      queueSendsNext,
      lifecycleWorking,
      subagentHeads,
      liveThoughtIds,
      shownPauses,
      forkOffer,
      workers,
      leavingTurns,
      turnWatch,
      botAnswers,
      botChat,
      usageLimitNoticeDraws,
      unfoldBotUpdates: unfoldedForFind,
      inSubagentSheet,
      foldedRequestMail,
      resolvedAskMessageIds,
      timedRows: botChat ? timedRows : undefined,
      showsMcpApp
    }),
    [
      showsMcpApp,
      botAnswers,
      botChat,
      unfoldedForFind,
      inSubagentSheet,
      foldedRequestMail,
      resolvedAskMessageIds,
      timedRows,
      leavingTurns,
      turnWatch,
      usageLimitNoticeDraws,
      workers,
      effectiveExpandedTurnKeys,
      imageSources,
      forkOffer,
      isWorking,
      queueSendsNext,
      lifecycleWorking,
      liveThoughtIds,
      shownPauses,
      liveTurnKey,
      openedPullRequests,
      partialTurnKey,
      paintedCut,
      foldedCutTurnKey,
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
  const { slots, forkPoint, quietTurnKeys, foldedTurnOf, owesLineSpace } = useMemo(
    () => streamedTranscript(buildInput, structureRows, messages),
    [streamedTranscript, buildInput, structureRows, messages]
  )
  const firstScreen = botHome?.firstScreen
  const hasDrawnSlots = slots.length > 0
  useLayoutEffect(() => {
    paintedSuffix.commit(visitKey, loadedMessageIds, {
      isVisible,
      firstScreen,
      readPhase: session.readPhase,
      hasDrawnSlots,
      readCurrent: session.readCurrent,
      structureRows,
      turnKeys,
      partialTurnKey
    })
  }, [
    paintedSuffix,
    visitKey,
    loadedMessageIds,
    isVisible,
    firstScreen,
    session.readPhase,
    hasDrawnSlots,
    session.readCurrent,
    structureRows,
    turnKeys,
    partialTurnKey
  ])
  const keepsLineSpace = tailRow === 'activity' && owesLineSpace
  const standing = stepLine ?? (keepsLineSpace ? NATIVE_CHAT_LIVE_LINE_SPACE : null)
  const lastLine = !input.turnEnded ? standing : held && held.key === liveTurnKey ? held.line : null
  useNativeChatQuietTurnLeave({
    quietTurnKeys,
    liveTurnKey,
    liveLine: lastLine,
    watch: turnWatch,
    working: isWorking || lifecycleWorking,
    leaving: leavingTurns,
    setLeaving: setLeavingTurns
  })
  return {
    slots,
    foldedTurnOf,
    forkPoint,
    liveLine,
    keepsLineSpace,
    liveStep,
    botChat,
    unfoldedForFind,
    quietTurnKeys,
    expandedTurnKeys: effectiveExpandedTurnKeys,
    onToggleExpandedTurn: toggleExpandedTurn,
    foldedCutTurnKey,
    showCutTurn
  }
}
