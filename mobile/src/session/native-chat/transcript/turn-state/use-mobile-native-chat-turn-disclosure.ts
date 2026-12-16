import { useMobileNativeChatGeneratedImageAnswers } from '../message-content/use-mobile-native-chat-generated-image-answers'
import { useMobileNativeChatTurnDiffs } from './use-mobile-native-chat-turn-diffs'
import type { MobileNativeChatTurnRow } from '../projection/use-mobile-native-chat-row-props'
import { useCallback, useMemo } from 'react'
import { useMobileNativeChatScopedOpenKeys } from './use-mobile-native-chat-scoped-open-keys'
import { foldBotItemNotes } from '../../../../../../src/shared/bots/bot-item-note-runs'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatReasoningDisclosureKey } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import { mobileLiveLineGate } from './mobile-native-chat-live-line-gate'
import { nativeChatLiveLine } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-live-line'
import { isNativeChatRowInLiveWorkingTurn } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-live-turn-membership'
import { nativeChatTurnMembership } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import { mobileNativeChatListedRows } from './mobile-native-chat-listed-rows'
import { NATIVE_CHAT_STREAMING_ID } from '../../../../../../src/shared/native-chat/transcript/streaming/native-chat-streaming'
import { mobileNativeChatFooterGap } from '../projection/mobile-native-chat-row-gaps'
import { useMobileNativeChatTranscriptRows } from './use-mobile-native-chat-transcript-rows'
import {
  nativeChatRowsInDrawOrder,
  nativeChatTurnBarRows
} from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-grouping'
import { useMobileNativeChatTurnStatus } from './use-mobile-native-chat-turn-status'
import { mobileNativeChatQuietTurns } from './mobile-native-chat-quiet-turns'
import { useMobileNativeChatQuietAnswers } from './use-mobile-native-chat-quiet-answers'
import { mobileNativeChatLiveLinePlacement } from './mobile-native-chat-live-line-placement'
import { mobileNativeChatReplyActionIndices } from './mobile-native-chat-reply-actions'
import { structuredAgentTurnOpeningSendPending } from '../../../../../../src/shared/agent-session/view/structured-agent-session-turn-timing'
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
  lineYields = false,
  receipts,
  scopeKey,
  showsTurnDiffs = true
}: MobileNativeChatTurnDisclosureInput): MobileNativeChatTurnDisclosureResult {
  const {
    rows: sourceRows,
    turnKeys,
    liveTurnKey,
    unresolvedRowIds,
    partialTurnKey
  } = useMemo(() => {
    if (!enabled) {
      return {
        rows: foldBotItemNotes(messages),
        turnKeys: NO_TURN_KEYS,
        liveTurnKey: undefined,
        unresolvedRowIds: undefined,
        partialTurnKey: undefined
      }
    }
    const membership = nativeChatTurnMembership(messages, turnJournal)
    const turnKeys = nativeChatRowsInDrawOrder(membership.turnKeys, membership.drawOrder)
    return {
      rows: foldBotItemNotes(nativeChatRowsInDrawOrder(messages, membership.drawOrder), turnKeys),
      turnKeys,
      liveTurnKey: membership.liveTurnKey,
      partialTurnKey: membership.partialTurnKey,
      unresolvedRowIds: membership.unresolvedRowIds
    }
  }, [enabled, messages, turnJournal])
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
  const summaries = useMobileNativeChatTurnDiffs(
    rows,
    enabled,
    showsTurnDiffs,
    turnKeys,
    partialTurnKey
  )
  const quiet = useMemo(
    () => (enabled ? mobileNativeChatQuietTurns(rows, turnKeys, completedByTurn, summaries) : null),
    [completedByTurn, enabled, rows, summaries, turnKeys]
  )
  const waiting = useMemo(
    () => mobileNativeChatListedRows(enabled, rows, quiet, stopping, turnJournal),
    [enabled, quiet, rows, stopping, turnJournal]
  )
  const [expandedTurnIds, toggleExpandedTurn] = useMobileNativeChatScopedOpenKeys(scopeKey)
  const [expandedReasoning, toggleReasoning] = useMobileNativeChatScopedOpenKeys(scopeKey)
  const [openUserMessages, toggleUserMessage] = useMobileNativeChatScopedOpenKeys(scopeKey)
  const bars = useMemo(() => nativeChatTurnBarRows(rows, turnKeys), [rows, turnKeys])

  const inLiveWorkingTurn = useCallback(
    (index: number) =>
      isNativeChatRowInLiveWorkingTurn(
        turnKeys[index],
        liveTurnKey,
        enabled && isWorking,
        unresolvedRowIds?.has(rows[index]!.id)
      ),
    [enabled, isWorking, liveTurnKey, turnKeys, unresolvedRowIds, rows]
  )
  const answers = useMobileNativeChatQuietAnswers({ enabled, rows, turnKeys, inLiveWorkingTurn })
  const activeActivityText = enabled && isWorking ? (activityText ?? null) : null
  const activeRetry = enabled && isWorking ? (retry ?? null) : null
  const gate = mobileLiveLineGate(enabled, isWorking, active, rows, liveTurnKey, turnKeys)
  const line = useMemo(
    () =>
      nativeChatLiveLine({
        draws: gate.working && !lineYields,
        thinking: active?.thinking === true,
        stopping,
        activityText: activeActivityText,
        retry: activeRetry,
        messages: rows,
        inLiveWorkingTurn
      }),
    [
      active,
      activeActivityText,
      activeRetry,
      gate.working,
      inLiveWorkingTurn,
      lineYields,
      rows,
      stopping
    ]
  )
  const liveReasoningId = line?.reasoning?.message.id
  const replyActionIndices = useMemo(
    () => mobileNativeChatReplyActionIndices(rows, turnKeys, inLiveWorkingTurn),
    [rows, turnKeys, inLiveWorkingTurn]
  )
  const { fold, trailingRunIndex, workRuns, rowGaps, turnLines, turnSummaries } =
    useMobileNativeChatTranscriptRows({
      enabled,
      rows,
      turnKeys,
      receipts,
      undrawnRows: answers.undrawnRows,
      completedByTurn,
      expandedTurnKeys: expandedTurnIds,
      liveReasoningId,
      turnDiffs: summaries,
      turnBars: { bars, quiet, active, activeTurnKey },
      replyActionIndices
    })
  const linePlacement = mobileNativeChatLiveLinePlacement(line, {
    active,
    activeTurnKey,
    bars,
    quiet,
    rows,
    listMessages: waiting.listMessages,
    liveRun: { trailingRunIndex, inLiveWorkingTurn }
  })
  const liveLine = useMemo<MobileNativeChatLiveLine | null>(
    () =>
      line && {
        ...line,
        awaitsAgent: gate.awaitsAgent,
        // A bare "Working…" or "Waiting for <agent>…" right under the turn line repeats it, so the
        // turn line spins in its place; a step the live run's header names repeats that run. Either
        // way the line stays mounted, empty, so TalkBack hears its next step.
        hidden: linePlacement === 'merged' || linePlacement === 'repeats',
        reasoningExpanded:
          line.reasoning !== null &&
          expandedReasoning.has(nativeChatReasoningDisclosureKey(line.reasoning.message.id))
      },
    [expandedReasoning, gate.awaitsAgent, line, linePlacement]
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
      return {
        turnDiff: summaries.get(message.id),
        turnStatus,
        ...(turnSummary ? { turnSummary } : {}),
        ...(turnLines.get(index) === 'above' ? { turnStatusAbove: true } : {}),
        ...(linePlacement === 'merged' && turnStatus !== null && turnKey === activeTurnKey
          ? { turnStatusLive: true as const }
          : {}),
        turnExpanded: turnKey ? expandedTurnIds.has(turnKey) : false,
        // Pass row keys to one stable handler; per-row closures defeat memoization and render-time ref caches can leak discarded state.
        turnKey: turnKey && fold.foldableTurnKeys.has(turnKey) ? turnKey : undefined,
        ...(turnKey === message.id ? { opensTurn: true as const } : {}),
        ...(turnKey !== undefined && answers.automationTurns.has(turnKey)
          ? { inAutomationTurn: true as const }
          : {}),
        ...(turnKey !== undefined && answers.actingTurns.has(turnKey)
          ? { inActingTurn: true as const }
          : {}),
        // A bot's answer that drew only its marker keeps just its turn's bar, as a folded row does.
        ...(fold.foldedRows.has(index) || answers.undrawnRows.has(index)
          ? { foldedAway: true }
          : {}),
        ...(receipts?.has(message.id) ? { hasReceipt: true } : {}),
        // Without a user boundary, session working state remains authoritative; bridge chat knows only its synthetic stream row is live.
        activeTurnIsWorking: enabled
          ? inLiveWorkingTurn(index)
          : isWorking && message.id === NATIVE_CHAT_STREAMING_ID,
        withoutMeta: message.role === 'assistant' && !replyActionIndices.has(index),
        trailingRun:
          index === trailingRunIndex ||
          (workRuns.heads.get(index)?.includes(rows[trailingRunIndex]!) ?? false),
        ...(workRuns.heads.has(index)
          ? { workRun: workRuns.heads.get(index), openReasoning: expandedReasoning }
          : {}),
        ...(workRuns.joined.has(index) ? { joinsWorkRun: true } : {}),
        ...(rowGaps.above.has(index) ? { rowGap: rowGaps.above.get(index) } : {}),
        ...(rowGaps.turnLine.has(index) ? { turnStatusGap: rowGaps.turnLine.get(index) } : {}),
        mayStillGrow: !lineYields && message.id === latestAssistantId,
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
      summaries,
      waiting,
      enabled,
      activeTurnKey,
      active,
      linePlacement,
      completedByTurn,
      expandedTurnIds,
      inLiveWorkingTurn,
      replyActionIndices,
      trailingRunIndex,
      workRuns,
      rowGaps,
      turnLines,
      turnSummaries,
      fold,
      receipts,
      rows,
      latestAssistantId,
      lineYields,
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
    onToggleTurn: toggleExpandedTurn,
    resolveRow,
    listMessages: waiting.listMessages,
    waitingRows: waiting.waitingRows,
    liveLine,
    footerGap,
    onToggleReasoning: toggleReasoning
  }
}
