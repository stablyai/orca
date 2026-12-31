import { useMobileNativeChatGeneratedImageAnswers } from '../message-content/use-mobile-native-chat-generated-image-answers'
import { mobileNativeChatTurnBars } from './mobile-native-chat-bot-turn-edges'
import { useMobileNativeChatTurnDiffs } from './use-mobile-native-chat-turn-diffs'
import type { MobileNativeChatTurnRow } from '../projection/use-mobile-native-chat-row-props'
import { useCallback, useMemo } from 'react'
import { useMobileNativeChatTurnEnd } from './use-mobile-native-chat-turn-end'
import { useMobileNativeChatScopedOpenKeys } from './use-mobile-native-chat-scoped-open-keys'
import { foldBotTurnNotes } from '../projection/mobile-bot-item-note-turns'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  nativeChatReasoningDisclosureKey,
  selectNativeChatLiveReasoning
} from '#shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import {
  mobileLiveLineGate,
  mobileNativeChatLiveLineView
} from './mobile-native-chat-live-line-gate'
import { nativeChatLiveLine } from '#shared/native-chat/transcript/row-content/native-chat-live-line'
import { isNativeChatRowInLiveWorkingTurn } from '#shared/native-chat/transcript/turns/native-chat-live-turn-membership'
import { nativeChatTurnMembership } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import { mobileNativeChatListedRows } from './mobile-native-chat-listed-rows'
import { NATIVE_CHAT_STREAMING_ID } from '#shared/native-chat/transcript/streaming/native-chat-streaming'
import { mobileNativeChatFooterGap } from '../projection/mobile-native-chat-row-gaps'
import { mobileNativeChatTurnLineSideProps } from './mobile-native-chat-turn-line-sides'
import { useMobileNativeChatTranscriptRows } from './use-mobile-native-chat-transcript-rows'
import {
  nativeChatRevisedRowsInDrawOrder,
  nativeChatRowsInDrawOrder
} from '#shared/native-chat/transcript/turns/native-chat-turn-grouping'
import { withJoinedRestartRows } from '#shared/native-chat/transcript/continuation/native-chat-joined-restart-rows'
import {
  projectionBesideStreamedText,
  rowsBesideStreamedText
} from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { linkMobileStreamedTail } from '../projection/use-mobile-native-chat-transient-data'
import { useMobileNativeChatTurnStatus } from './use-mobile-native-chat-turn-status'
import { useMobileNativeChatQuietTurns } from './mobile-native-chat-quiet-turns'
import { useMobileNativeChatQuietAnswers } from './use-mobile-native-chat-quiet-answers'
import { mobileNativeChatLiveLineRepeatsRun } from './mobile-native-chat-live-line-repeats-run'
import { useMobileNativeChatTurnEffects } from './use-mobile-native-chat-turn-effects'
import { noteMobileNativeChatSetupRowsSubset } from '../bot-cards/mobile-native-chat-setup-run'
import { structuredAgentTurnOpeningSendPending } from '#shared/agent-session/view/structured-agent-session-turn-timing'
import type {
  MobileNativeChatLiveLine,
  MobileNativeChatTurnDisclosureInput,
  MobileNativeChatTurnDisclosureResult
} from './mobile-native-chat-turn-disclosure-types'

export type { MobileNativeChatLiveLine }

const NO_TURN_KEYS: readonly undefined[] = []

export function useMobileNativeChatTurnDisclosure({
  messages,
  enabled,
  isWorking,
  workingStartedAt,
  settledTurns,
  turnJournal = null,
  thinking = false,
  activityText = null,
  retry = null,
  stopping = false,
  waitingOnYou = false,
  receipts,
  scopeKey,
  readerAway = false,
  showsTurnDiffs = true
}: MobileNativeChatTurnDisclosureInput): MobileNativeChatTurnDisclosureResult {
  linkMobileStreamedTail(messages)
  const structure = projectionBesideStreamedText(messages)
  const items = turnJournal ? rowsBesideStreamedText(turnJournal.items) : undefined
  const submissions = turnJournal?.submissions
  const latestTurn = turnJournal?.latestTurn
  const working = turnJournal?.working
  const membership = useMemo(() => {
    if (!enabled) {
      return null
    }
    const next = nativeChatTurnMembership(
      structure,
      items ? { items, submissions: submissions ?? [], latestTurn, working } : null
    )
    return { ...next, turnKeys: nativeChatRowsInDrawOrder(next.turnKeys, next.drawOrder) }
  }, [enabled, structure, items, submissions, latestTurn, working])
  const {
    ordered,
    turnKeys,
    rows: sourceRows
  } = useMemo(() => {
    const rawTurnKeys = membership ? membership.turnKeys : NO_TURN_KEYS
    const rawOrdered = membership
      ? nativeChatRevisedRowsInDrawOrder(messages, membership.drawOrder)
      : messages
    const joined = enabled
      ? withJoinedRestartRows({ messages: rawOrdered, turnKeys: rawTurnKeys })
      : { messages: rawOrdered, turnKeys: rawTurnKeys }
    noteMobileNativeChatSetupRowsSubset(joined.messages, messages)
    return {
      ordered: joined.messages,
      turnKeys: joined.turnKeys,
      rows: foldBotTurnNotes(
        joined.messages,
        joined.turnKeys,
        isWorking ? membership?.liveTurnKey : undefined
      )
    }
  }, [enabled, isWorking, membership, messages])
  const { liveTurnKey, partialTurnKey, unresolvedRowIds } = membership ?? {}
  const turnStatuses = useMobileNativeChatTurnStatus({
    turnKeys,
    liveTurnKey,
    enabled,
    // The clock starts once the host has the opening message.
    isWorking:
      isWorking && !structuredAgentTurnOpeningSendPending(liveTurnKey, turnJournal?.submissions),
    workingStartedAt,
    settledTurns,
    thinking,
    scopeKey
  })
  const { active, activeTurnKey, completedByTurn } = turnStatuses
  const rows = useMobileNativeChatGeneratedImageAnswers(
    enabled,
    sourceRows,
    turnKeys,
    completedByTurn
  )
  const { turnDiffs, drawnDiffs } = useMobileNativeChatTurnDiffs(
    rows,
    enabled,
    showsTurnDiffs,
    turnKeys,
    partialTurnKey,
    { liveTurnKey, isWorking, hostWorking: turnJournal?.working }
  )
  const quiet = useMobileNativeChatQuietTurns(
    enabled,
    rows,
    turnKeys,
    completedByTurn,
    turnDiffs,
    partialTurnKey
  )
  const waiting = useMemo(
    () => mobileNativeChatListedRows(enabled, rows, quiet, stopping, turnJournal),
    [enabled, quiet, rows, stopping, turnJournal]
  )
  const [expandedTurnIds, toggleExpandedTurn] = useMobileNativeChatScopedOpenKeys(scopeKey)
  const { turnEnds, keptOpenTurnKeys, closeKeptTurn, closeKeptTurns } = useMobileNativeChatTurnEnd({
    scopeKey,
    isWorking: enabled && isWorking,
    activeTurnKey,
    completedByTurn,
    readerAway
  })
  const onToggleTurn = useCallback(
    (turnKey: string) =>
      keptOpenTurnKeys.has(turnKey) ? closeKeptTurn(turnKey) : toggleExpandedTurn(turnKey),
    [closeKeptTurn, keptOpenTurnKeys, toggleExpandedTurn]
  )
  const [expandedReasoning, toggleReasoning] = useMobileNativeChatScopedOpenKeys(scopeKey)
  const [openUserMessages, toggleUserMessage] = useMobileNativeChatScopedOpenKeys(scopeKey)
  const bars = useMemo(() => mobileNativeChatTurnBars(rows, turnKeys), [rows, turnKeys])

  const inLiveTurn = useCallback(
    (index: number) =>
      isNativeChatRowInLiveWorkingTurn(
        turnKeys[index],
        liveTurnKey,
        enabled,
        unresolvedRowIds?.has(rows[index]!.id)
      ),
    [enabled, liveTurnKey, turnKeys, unresolvedRowIds, rows]
  )
  const inLiveWorkingTurn = useCallback(
    (index: number) => isWorking && inLiveTurn(index),
    [isWorking, inLiveTurn]
  )
  const answers = useMobileNativeChatQuietAnswers({
    enabled,
    rows,
    turnKeys,
    turnDiffs,
    inLiveWorkingTurn,
    receipts,
    // The live bar remains for one render while local timing settles.
    stepTurn: isWorking || active?.workedSeconds === null ? inLiveTurn : undefined
  })
  const activeActivityText = enabled && isWorking ? (activityText ?? null) : null
  const activeRetry = enabled && isWorking ? (retry ?? null) : null
  const gate = mobileLiveLineGate(enabled, isWorking, active, rows, liveTurnKey, turnKeys)
  const line = useMemo(
    () =>
      nativeChatLiveLine({
        draws: gate.working,
        thinking: active?.thinking === true,
        stopping,
        activityText: activeActivityText,
        retry: activeRetry,
        startedAt: active?.startedAt,
        reasoning: () =>
          active?.thinking === true && !waitingOnYou
            ? selectNativeChatLiveReasoning(rows, inLiveWorkingTurn)
            : null
      }),
    [
      active,
      activeActivityText,
      activeRetry,
      gate.working,
      inLiveWorkingTurn,
      waitingOnYou,
      rows,
      stopping
    ]
  )
  const liveReasoningId = line?.reasoning?.message.id
  const { effectProps, drawn } = useMobileNativeChatTurnEffects(
    { rows, setupRows: ordered, turnKeys, inLiveWorkingTurn, isWorking },
    answers.undrawnRows,
    quiet?.ids,
    receipts
  )
  const { fold, trailingRunIndex, workRuns, rowGaps, turnLines, turnSummaries } =
    useMobileNativeChatTranscriptRows({
      enabled,
      rows,
      turnKeys,
      receipts,
      markerAnswers: answers.markerAnswers,
      completedByTurn,
      expandedTurnKeys: expandedTurnIds,
      keptOpenTurnKeys,
      liveReasoningId,
      turnDiffs: drawnDiffs,
      turnBars: { bars, quiet, active, activeTurnKey },
      ...drawn
    })
  const repeatsRun = mobileNativeChatLiveLineRepeatsRun(line, {
    rows,
    listMessages: waiting.listMessages,
    undrawn: (row, at) => answers.undrawnContent.has(waiting.indexById?.get(row.id) ?? at),
    trailingRunIndex,
    inLiveWorkingTurn
  })
  const liveLine = useMemo(
    () =>
      mobileNativeChatLiveLineView(line, {
        awaitsAgent: gate.awaitsAgent,
        waitingOnYou,
        repeatsRun,
        expandedReasoning,
        rows,
        listMessages: waiting.listMessages
      }),
    [
      expandedReasoning,
      gate.awaitsAgent,
      line,
      repeatsRun,
      rows,
      waiting.listMessages,
      waitingOnYou
    ]
  )
  const footerGap = useMemo(
    () => mobileNativeChatFooterGap(waiting.listMessages, waiting.indexById, rowGaps.bottoms),
    [rowGaps, waiting]
  )
  const presentation = useMemo(
    () => ({ rows, workRuns, turnKeys, receipts }),
    [rows, workRuns, turnKeys, receipts]
  )
  const latestAssistantId = useMemo(
    () => waiting.listMessages.findLast((row) => row.role === 'assistant')?.id ?? null,
    [waiting.listMessages]
  )
  const resolveRow = useCallback(
    (listIndex: number, message: NativeChatMessage): MobileNativeChatTurnRow => {
      const index = waiting.indexById?.get(message.id) ?? listIndex
      const turnKey = turnKeys[index]
      const turnStatus =
        turnKey !== undefined && turnLines.has(index)
          ? turnKey === activeTurnKey
            ? active
            : (completedByTurn[turnKey] ?? null)
          : null
      const turnSummary =
        turnStatus?.workedSeconds != null && turnKey ? turnSummaries.get(turnKey) : undefined
      const turnDiff = drawnDiffs.get(message.id)
      return {
        turnDiff,
        ...effectProps(index, message.id),
        turnStatus,
        ...(turnSummary ? { turnSummary } : {}),
        ...mobileNativeChatTurnLineSideProps(turnLines.get(index)),
        turnExpanded: turnKey
          ? expandedTurnIds.has(turnKey) || keptOpenTurnKeys.has(turnKey)
          : false,
        // Pass row keys to one stable handler; per-row closures defeat memoization and render-time ref caches can leak discarded state.
        turnKey: turnKey && fold.foldableTurnKeys.has(turnKey) ? turnKey : undefined,
        ...(turnKey === message.id ? { opensTurn: true as const } : {}),
        ...(turnKey !== undefined && answers.automationTurns.has(turnKey)
          ? { inAutomationTurn: true as const }
          : {}),
        // A chat without turn records knows a changed file only by the card under the row.
        ...(turnDiff !== undefined || (turnKey !== undefined && answers.actingTurns.has(turnKey))
          ? { inActingTurn: true as const }
          : {}),
        // A bot's answer that drew only its marker keeps just its turn's bar, as a folded row does.
        ...(fold.foldedRows.has(index) || drawn.undrawnRows.has(index) ? { foldedAway: true } : {}),
        ...(fold.keptOpenRows.has(index) ? { keptOpen: true as const } : {}),
        ...(receipts?.has(message.id) ? { hasReceipt: true } : {}),
        // Without a user boundary, session working state remains authoritative; bridge chat knows only its synthetic stream row is live.
        activeTurnIsWorking: enabled
          ? inLiveWorkingTurn(index)
          : isWorking && message.id === NATIVE_CHAT_STREAMING_ID,
        withoutMeta: message.role === 'assistant' && !drawn.replyActionIndices.has(index),
        trailingRun:
          index === trailingRunIndex ||
          (workRuns.heads.get(index)?.includes(rows[trailingRunIndex]!) ?? false),
        ...(workRuns.heads.has(index)
          ? { workRun: workRuns.heads.get(index), openReasoning: expandedReasoning }
          : {}),
        ...(workRuns.joined.has(index) ? { joinsWorkRun: true } : {}),
        ...(rowGaps.above.has(index) ? { rowGap: rowGaps.above.get(index) } : {}),
        ...(rowGaps.turnLine.has(index) ? { turnStatusGap: rowGaps.turnLine.get(index) } : {}),
        mayStillGrow: !waitingOnYou && message.id === latestAssistantId,
        reasoningIsLive: message.id === liveReasoningId,
        reasoningExpanded:
          message.role === 'reasoning' &&
          expandedReasoning.has(nativeChatReasoningDisclosureKey(message.id)),
        onToggleReasoning: toggleReasoning,
        userMessageOpen: message.role === 'user' && openUserMessages.has(message.id),
        onToggleUserMessage: toggleUserMessage
      }
    },
    [
      turnKeys,
      answers,
      drawn,
      effectProps,
      drawnDiffs,
      waiting,
      enabled,
      activeTurnKey,
      active,
      completedByTurn,
      expandedTurnIds,
      keptOpenTurnKeys,
      inLiveWorkingTurn,
      trailingRunIndex,
      workRuns,
      rowGaps,
      turnLines,
      turnSummaries,
      fold,
      receipts,
      rows,
      latestAssistantId,
      waitingOnYou,
      liveReasoningId,
      expandedReasoning,
      toggleReasoning,
      isWorking,
      openUserMessages,
      toggleUserMessage
    ]
  )

  return {
    active,
    presentation,
    activeActivityText,
    onToggleTurn,
    turnEnds,
    onStepsLeft: keptOpenTurnKeys.size > 0 ? closeKeptTurns : undefined,
    resolveRow,
    listMessages: waiting.listMessages,
    waitingRows: waiting.waitingRows,
    liveLine,
    footerGap,
    onToggleReasoning: toggleReasoning,
    foldedPartialTurnKey:
      partialTurnKey !== undefined &&
      fold.foldableTurnKeys.has(partialTurnKey) &&
      !expandedTurnIds.has(partialTurnKey) &&
      !keptOpenTurnKeys.has(partialTurnKey)
        ? partialTurnKey
        : undefined
  }
}
