import type { NativeChatMessageListProps } from './native-chat-message-list-props'
import { NativeChatNeedsYouIsland } from './bot-items/NativeChatNeedsYouIsland'
import { NativeChatTranscriptViewport } from './NativeChatTranscriptViewport'
import { useNativeChatToolRunScroll as useToolRunScroll } from './viewport/scroll/native-chat-transcript-scroll-context'
import { NativeChatTranscriptColumn } from './NativeChatTranscriptColumn'
import { NativeChatNewRowsAnnouncement } from './viewport/new-rows/NativeChatNewRowsMarker'
import { useNativeChatNewRowsMarker } from './viewport/new-rows/native-chat-new-rows-marker'
import { useNativeChatRowTypography } from './viewport/virtualization/use-native-chat-row-typography'
import { useNativeChatShownRows } from './conversation/slots/use-native-chat-shown-rows'
import { useCallback, useMemo, useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { nativeChatShowsTurnDiffSummary } from '#shared/native-chat/settings/native-chat-appearance-settings'
import { useNativeChatTranscriptProjection } from './conversation/projection/use-native-chat-transcript-projection'
import { useNativeChatQuestionReceipts } from './conversation/projection/use-native-chat-question-receipts'
import { useNativeChatTaskListPredecessors } from './tools/use-native-chat-task-list-predecessors'
import { NativeChatLoadedMessagesContext } from './tools/tasks/native-chat-launch-call-context'
import { NativeChatDockedTaskList } from './tools/tasks/NativeChatDockedTaskList'
import { useNativeChatTurnStatus } from './conversation/turns/use-native-chat-turn-status'
import { NativeChatAwaitingInputRow } from './prompts/NativeChatAwaitingInputRow'
import {
  NativeChatLiveLineSpace,
  NativeChatTurnActivityLine
} from './messages/reasoning/NativeChatTurnActivityLine'
import {
  NativeChatSwitchingAccountsLine,
  useNativeChatHeldSettledTurns
} from './messages/reasoning/NativeChatSwitchingAccountsLine'
import {
  NativeChatTranscriptItems,
  NativeChatWaitingTranscriptItems
} from './viewport/virtualization/NativeChatTranscriptItems'
import { useNativeChatTranscriptRowContext } from './conversation/slots/use-native-chat-transcript-row-context'
import {
  nativeChatLiveBarHoldsLine,
  splitNativeChatSlotsWaitingBehindLiveTurn
} from './conversation/slots/native-chat-transcript-slot-selection'
import { parentQueueSendsNext } from './conversation/slots/native-chat-transcript-input'
import { useNativeChatTranscriptSlots } from './conversation/slots/use-native-chat-transcript-slots'
import { useNativeChatStoppedCutTurn } from './conversation/slots/use-native-chat-folded-cut-turn'
import { useNativeChatTranscriptWindow } from './viewport/virtualization/use-native-chat-transcript-window'
import { nativeChatCatchUp } from './viewport/history/native-chat-catch-up'
import { useNativeChatKeptPage } from './viewport/history/use-native-chat-kept-page'
import { useNativeChatHistoryRetention } from './viewport/history/use-native-chat-history-retention'
import { useNativeChatSubagentScope } from './subagents/use-native-chat-subagent-scope'
import {
  useNativeChatSettledTurnFold,
  useNativeChatTurnFoldMotion
} from './conversation/turns/use-native-chat-turn-fold-motion'
import type { NativeChatTranscriptSlot } from './conversation/slots/native-chat-transcript-slots'
import {
  useNativeChatSideChatForkOffer,
  useNativeChatSideChatForkPointReport
} from './messages/actions/use-native-chat-side-chat'
import { useNativeChatTranscriptScroll } from './viewport/scroll/use-native-chat-transcript-scroll'
import { useNativeChatOlderHistoryAutoload } from './viewport/history/use-native-chat-older-history-autoload'
import { NativeChatOlderHistoryRow } from './viewport/history/NativeChatOlderHistoryRow'
import { useNativeChatSelectionHoldsPlace } from './viewport/history/use-native-chat-selection-holds-place'
import { useNativeChatEndStanding } from './viewport/history/use-native-chat-end-standing'
import { NativeChatLatestLoadingLine } from './viewport/history/NativeChatLatestLoadingLine'
import { useNativeChatLatestWait } from './viewport/history/use-native-chat-latest-wait'
import { useNativeChatMessageRail } from './viewport/rail/use-native-chat-message-rail'
import { NativeChatMessageRail } from './viewport/rail/NativeChatMessageRail'
import {
  useNativeChatNavigation,
  useNativeChatNavigationRequest
} from './viewport/navigation/use-native-chat-transcript-navigation'
import {
  readerGestureDirection,
  type ReaderGesture
} from './viewport/scroll/native-chat-autoscroll'
import { useNativeChatReaderScrollInput } from './viewport/scroll/native-chat-reader-scroll-input'
import { useNativeChatMessageListHandle } from './messages/actions/use-native-chat-reveal-latest'

import { nativeChatUnsettledTurnKey } from '#shared/native-chat/tools/native-chat-turn-diffs'
import { NativeChatTurnHistoryScope } from './tools/diffs/NativeChatTurnHistory'
import { useNativeChatTurnDiffs } from './tools/diffs/use-native-chat-turn-diffs'
import { useNativeChatTurnOpenedPullRequests } from './tools/pull-requests/use-native-chat-turn-opened-pull-requests'
import { NativeChatPullRequestChangeContext } from './tools/pull-requests/NativeChatOpenedPullRequestCard'
import { useNativeChatTranscriptTail } from './conversation/slots/native-chat-transcript-tail-row'
import { useRereadWorkersOnNewRows } from './native-chat-workers-context'
import { NativeChatLiveStepScope } from './conversation/turns/NativeChatLiveClock'
import { NativeChatBotHomeScope } from './NativeChatBotHomeScope'

const NO_SLOTS: readonly NativeChatTranscriptSlot[] = []

export function NativeChatMessageList({
  ref,
  session,
  journalItems,
  journalSubmissions,
  journalLatestTurn: latestTurn,
  journalHostWork: hostWork,
  subagentRoster,
  subagentView,
  railOutline = null,
  isVisible = true,
  isWorking,
  queueSendsNext,
  expandSignal,
  workingStartedAt,
  settledTurns: journalSettledTurns,
  deliveryNotices,
  timedRows,
  awaitingInput = null,
  turnActivity,
  stopping: stopRequested = false,
  runtimeContext,
  botHome,
  turnBot,
  structuredAttachments = false,
  workerChip
}: NativeChatMessageListProps): React.JSX.Element {
  const receipts = useNativeChatQuestionReceipts(journalItems)
  const settledTurns = useNativeChatHeldSettledTurns(
    journalSettledTurns,
    journalItems,
    journalSubmissions,
    latestTurn
  )
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const transcriptKey = `${session.agent}:${session.sessionId ?? ''}:${subagentView?.agentId ?? ''}:${session.conversationKey ?? ''}`
  const { hasMore, loadingEarlier: paging, loadEarlier } = session
  const catchUp = nativeChatCatchUp(session)
  const historyRetention = useNativeChatHistoryRetention({
    ...session,
    catchUp,
    isVisible,
    root: contentRef,
    sourceKey: `${session.agent}:${session.sessionId}`
  })

  const { messages: conversation, subagentRows } = useNativeChatTranscriptProjection(
    session,
    journalItems,
    journalSubmissions,
    latestTurn
  )
  const scope = useNativeChatSubagentScope({
    view: subagentView,
    conversation,
    subagentRows,
    roster: subagentRoster,
    journalItems,
    journalSubmissions,
    latestTurn,
    hasOlder: hasMore,
    isWorking
  })
  const { agentId: subagentId, messages, turnRows, working, rowsInOrder } = scope
  useRereadWorkersOnNewRows(journalItems?.length ?? 0)
  // Pending reads cannot page, and failed ones only by hand; recovery remounts the sentinel to recheck its range.
  const showOlderHistory =
    hasMore && (session.readPhase === 'ready' || catchUp === 'failed') && scope.pagesHistory
  const endStanding = useNativeChatEndStanding(hasMore, scope, transcriptKey)
  // Ids never change with a reply's text, so the set holds while one streams.
  const saved = turnRows.structureMessages ?? messages
  const loadedMessageIds = useMemo(() => new Set(saved.map(({ id }) => id)), [saved])
  const taskListPredecessors = useNativeChatTaskListPredecessors(messages)
  const { liveTurnKey } = turnRows
  const shown = useNativeChatShownRows(turnRows)
  const { messages: rows, turnKeys, structureMessages } = shown
  const latestTurnKey = turnKeys.findLast((key) => key !== undefined)
  const showTurnDiffs = useAppStoreKey('settings', nativeChatShowsTurnDiffSummary)
  const turns = scope.conversationTurns
  const turnDiffs = useNativeChatTurnDiffs(showTurnDiffs && !turnBot ? turns : null, rowsInOrder)
  const openedPullRequests = useNativeChatTurnOpenedPullRequests(turns, rowsInOrder)
  // The clock starts once the host has the opening message.
  const turnWorking =
    working && (liveTurnKey === undefined || deliveryNotices?.get(liveTurnKey)?.sending !== true)
  const turnStatuses = useNativeChatTurnStatus({
    turnKeys,
    liveTurnKey,
    isWorking: turnWorking,
    workingStartedAt,
    settledTurns
  })
  const {
    expandedTurnIds,
    expandTurn,
    onToggleExpandedTurn,
    turnToggleRevision,
    holdingWork,
    turnChange
  } = useNativeChatTurnFoldMotion({
    scrollRef,
    transcriptKey,
    isVisible,
    isWorking: turnWorking,
    liveTurnKey,
    turnKeys,
    turnStatuses,
    reading: historyRetention.reading
  })
  const displayWorking = working || holdingWork
  // The host's status can clear just before the turn's end arrives; the Stop its rows record holds.
  const stopping = stopRequested || (working && hostWork?.stopTaken === true)
  // Only unshown prompts need a waiting tail row; prompt cards explain their own wait.
  const tail = useNativeChatTranscriptTail(displayWorking, awaitingInput, {
    shown,
    liveTurnKey,
    deliveryNotices,
    journalSubmissions,
    inSubagent: subagentId !== null,
    agent: session.agent,
    turnStatuses
  })
  const { measureContent, typography } = useNativeChatRowTypography(contentRef, isVisible)
  const transcript = useNativeChatTranscriptSlots({
    ...turnRows,
    hasOlder: hasMore,
    agentName: session.agent,
    transcriptKey,
    readCurrent: session.readCurrent,
    journalItems,
    hostClockOffsetMs: hostWork?.hostClockOffsetMs,
    timedRows,
    typography,
    messages: rows,
    structureMessages,
    turnKeys,
    receipts,
    turnStatuses: tail.turnBars,
    turnDiffs,
    openedPullRequests: openedPullRequests.byTurn,
    expandedTurnKeys: expandedTurnIds,
    isWorking: displayWorking,
    turnEnded: holdingWork && !working,
    queueSendsNext: parentQueueSendsNext(subagentId, queueSendsNext),
    lifecycleWorking: subagentId === null && session.transcriptLifecycle?.state === 'working',
    subagentHeads: scope.heads,
    forkOffer: useNativeChatSideChatForkOffer(latestTurnKey),
    line: { ...tail, stopping, activityText: turnActivity?.text, retry: turnActivity?.retry }
  })
  useNativeChatSettledTurnFold(turnChange, transcript.quietTurnKeys)
  useNativeChatSideChatForkPointReport(transcript.forkPoint)
  // A message waiting behind the live turn draws after that turn's live activity, not inside it.
  const { slots, waitingSlots } = useMemo(
    () =>
      splitNativeChatSlotsWaitingBehindLiveTurn(
        transcript.slots,
        journalItems,
        stopping,
        journalSubmissions,
        { latestTurn, ...hostWork }
      ),
    [transcript.slots, journalItems, stopping, journalSubmissions, latestTurn, hostWork]
  )
  const barLine =
    tail.waitingFor !== null && nativeChatLiveBarHoldsLine(slots) ? transcript.liveLine : null
  const navigationRequest = useNativeChatNavigationRequest(slots, transcriptKey, isVisible)
  const newRows = useNativeChatNewRowsMarker(
    slots,
    waitingSlots,
    expandedTurnIds,
    isVisible && session.readCurrent === true,
    transcriptKey
  )
  const transcriptWindow = useNativeChatTranscriptWindow({
    scrollRef,
    slots,
    unfoldedForFind: transcript.unfoldedForFind,
    isVisible,
    // Rail jumps, diff reveals and subagent reveals share one mutually exclusive pin.
    revealIndex: navigationRequest.revealIndex,
    newRowsMarkerIndex: newRows.index,
    typography,
    transcriptKey
  })
  const transcriptScroll = useNativeChatTranscriptScroll({
    scrollRef,
    contentRef,
    // While streaming, the resize observer follows measured growth before paint. Pinning each estimate can block on the compositor.
    itemCount: displayWorking && typeof ResizeObserver !== 'undefined' ? undefined : slots.length,
    // Newest or older rows landing is one step, even while the agent works.
    landing: `${session.readCurrent}:${saved[0]?.id}`,
    isWorking: displayWorking,
    showsTailRow: tail.tailRow !== null,
    isVisible,
    turnToggleRevision,
    alignToViewportTop: transcriptWindow.alignToViewportTop,
    isAlignPending: transcriptWindow.isAlignPending,
    scrollToEnd: transcriptWindow.scrollToEnd,
    restoreScrollOffset: transcriptWindow.restoreScrollOffset,
    consumeProgrammaticScroll: transcriptWindow.consumeProgrammaticScroll,
    takePendingApplicationGeometry: transcriptWindow.takePendingApplicationGeometry,
    reconcileReaderScroll: transcriptWindow.reconcileReaderScroll,
    onLeaveEnd: historyRetention.leaveEnd,
    onReturnToEnd: historyRetention.returnToEnd,
    onToggleResumesFollowing: historyRetention.resumeLive,
    transcriptKey
  })
  const { showJump, onScroll, scrollToBottom, readerAtEnd, scrollMessageToTop, readerLeavesEnd } =
    transcriptScroll
  // A subagent's view and an older window are not the newest page of the chat.
  useNativeChatKeptPage(
    subagentId === null && !session.returnToLive ? session.keepPageFrom : undefined,
    isVisible,
    { slots, journalItems, committedRowSizes: transcriptWindow.committedRowSizes, readerAtEnd }
  )
  const toolRunScroll = useToolRunScroll(scrollRef, isVisible, transcriptWindow, transcriptScroll)
  const latestWait = useNativeChatLatestWait({
    isVisible,
    catchUp,
    rowCount: slots.length,
    awayFromEnd: historyRetention.browsing || showJump,
    selecting: historyRetention.selecting,
    transcriptKey
  })
  const olderHistory = useNativeChatOlderHistoryAutoload({
    scrollRef,
    historyKey: `${transcriptKey}:${session.olderHistoryGeneration}`,
    isVisible,
    hasMore: showOlderHistory,
    autoLoad: historyRetention.autoLoadHistory,
    pausesFill: historyRetention.selecting,
    catchUp: historyRetention.autoLoadCatchUp,
    fillsWhileWaiting: endStanding.stands && latestWait,
    onManualLoad: readerLeavesEnd,
    loadingEarlier: paging,
    loadEarlier
  })
  useNativeChatStoppedCutTurn(showOlderHistory && !olderHistory.isAutoLoadEnabled, transcript)
  useNativeChatSelectionHoldsPlace(historyRetention.selecting, catchUp, transcriptScroll.holdPlace)
  const rail = useNativeChatMessageRail({
    scrollRef,
    // The rail outlines the conversation's prompts; a subagent's view has none.
    slots: subagentId === null ? slots : NO_SLOTS,
    turnRows,
    virtualItems: transcriptWindow.virtualItems,
    outline: railOutline
  })
  const navigation = useNativeChatNavigation({
    request: navigationRequest,
    rail,
    slots,
    waitingSlots,
    conversation,
    subagentRows,
    roster: subagentRoster,
    journalItems,
    subagentId,
    subagentOpened: subagentView?.opened,
    transcriptKey,
    session,
    catchUp,
    isVisible,
    loadEarlier: olderHistory.loadEarlier,
    offerManualPaging: olderHistory.offerManualPaging,
    holdHistory: historyRetention.leaveEnd,
    releaseHistory: historyRetention.returnToEnd,
    scrollRef,
    scrollMessageToTop,
    readerLeavesEnd,
    readerAtEnd,
    scrollToBottom,
    expandFoldedItem: (itemId) => {
      const turnKey = transcript.foldedTurnOf(itemId)
      if (turnKey === undefined) {
        return false
      }
      expandTurn(turnKey)
      return true
    }
  })
  const { askForOlder } = historyRetention
  const onReaderScroll = useCallback(
    (gesture?: ReaderGesture) => {
      navigation.beginNavigation()
      transcriptScroll.recordReaderScroll()
      if (gesture && readerGestureDirection(gesture) !== 1) {
        askForOlder()
      }
    },
    [navigation, transcriptScroll, askForOlder]
  )
  const readerInput = useNativeChatReaderScrollInput(scrollRef, {
    onReaderScroll,
    onTakeScroll: transcriptWindow.cancelAlign,
    onReaderAct: transcriptWindow.releaseEndPin,
    onLeaveEnd: readerLeavesEnd,
    onScrollGesture: transcriptScroll.forwardedGesture
  })
  useNativeChatMessageListHandle(ref, {
    readerAtEnd,
    navigation,
    scrollToBottom,
    onSent: newRows.dismiss,
    revealFindMatch: readerInput.revealFindMatch,
    slots: transcript.slots
  })

  const sharedRowContext = useNativeChatTranscriptRowContext({
    session,
    turnBot,
    hostWork,
    structuredAttachments,
    expandSignal,
    revealedDiff: navigationRequest.revealedDiff,
    taskListPredecessors,
    expandedTurnIds,
    latestTurnKey,
    deliveryNotices,
    runtimeContext,
    onToggleExpandedTurn,
    onOpenSubagent: scope.open,
    onScrollMessageToTop: scrollMessageToTop,
    onRevealDiff: navigation.revealDiff
  })
  const rowContext = useMemo(() => ({ ...sharedRowContext, barLine }), [sharedRowContext, barLine])

  const list = (
    <NativeChatBotHomeScope kickoff={botHome} isVisible={isVisible}>
      <NativeChatPullRequestChangeContext.Provider value={openedPullRequests.latestChangeKey}>
        <div className="relative flex min-h-0 flex-1 flex-col bg-chat-pane">
          {scope.header}
          <NativeChatTranscriptViewport
            scrollRef={scrollRef}
            scrollerProps={{ onScroll, ...readerInput.scrollerProps }}
            toolRunScroll={toolRunScroll}
            forwardedGesture={readerInput.forwardedGesture}
            // An older window's end isn't the latest, so the jump stays offered there.
            showJump={showJump || session.returnToLive !== undefined}
            onJump={navigation.jumpToLatest}
            besideJump={
              isVisible && (
                <NativeChatNeedsYouIsland
                  slots={slots}
                  range={transcriptWindow.visibleRange}
                  scrollRef={scrollRef}
                />
              )
            }
            label={scope.regionLabel}
            memoryKey={transcriptKey}
            overlays={
              <>
                <NativeChatMessageRail
                  key={session.transcriptIdentity ?? session.sessionId}
                  rail={rail}
                  onSelect={navigation.selectRailItem}
                  pendingId={navigation.pendingRailId}
                  listEnabled={isVisible}
                />
                <NativeChatLatestLoadingLine
                  key={transcriptKey}
                  mounted={isVisible && catchUp === 'waiting' && slots.length > 0}
                  shown={latestWait}
                />
                <NativeChatNewRowsAnnouncement marked={newRows.marker !== undefined} />
              </>
            }
          >
            {showOlderHistory && (
              <NativeChatOlderHistoryRow
                key={transcriptKey}
                olderHistory={olderHistory}
                loadingEarlier={paging}
                quiet={latestWait}
              />
            )}
            <div className={endStanding.outerClass}>
              <NativeChatTranscriptColumn
                ref={measureContent}
                className={endStanding.columnClass}
                botFindUnfolded={transcript.botChat ? transcript.unfoldedForFind : undefined}
              >
                {scope.lead}
                <NativeChatTranscriptItems
                  transcriptKey={transcriptKey}
                  navigationRequest={navigationRequest}
                  slots={slots}
                  timedRows={timedRows}
                  loadedMessageIds={loadedMessageIds}
                  context={rowContext}
                  window={transcriptWindow}
                  isFollowingEnd={transcriptScroll.isFollowingEnd}
                  newRowsMarker={newRows.marker}
                />
                {barLine ? null : transcript.liveLine ? (
                  <NativeChatTurnActivityLine
                    line={transcript.liveLine}
                    context={rowContext}
                    above={slots.at(-1)}
                  />
                ) : tail.tailRow === 'awaiting-input' ? (
                  <NativeChatAwaitingInputRow subject={null} pending />
                ) : (
                  <NativeChatSwitchingAccountsLine
                    agent={subagentId === null ? session.agent : null}
                  >
                    {transcript.keepsLineSpace ? (
                      <NativeChatLiveLineSpace above={slots.at(-1)} />
                    ) : null}
                  </NativeChatSwitchingAccountsLine>
                )}
                <NativeChatWaitingTranscriptItems slots={waitingSlots} context={rowContext} />
              </NativeChatTranscriptColumn>
            </div>
          </NativeChatTranscriptViewport>
          {workerChip}
          <NativeChatDockedTaskList
            key={session.sessionId}
            messages={turnRows.structureMessages ?? turnRows.messages}
            turnKeys={turnRows.turnKeys}
            inline={scope.inSheet}
          />
          {scope.footer}
        </div>
      </NativeChatPullRequestChangeContext.Provider>
    </NativeChatBotHomeScope>
  )
  return (
    <NativeChatLoadedMessagesContext value={saved}>
      <NativeChatLiveStepScope step={transcript.liveStep}>
        <NativeChatTurnHistoryScope
          transcriptKey={transcriptKey}
          visible={isVisible && showTurnDiffs}
          rows={turns}
          diffs={turnDiffs}
          unsettled={nativeChatUnsettledTurnKey(
            liveTurnKey,
            displayWorking || session.transcriptLifecycle?.state === 'working',
            parentQueueSendsNext(subagentId, queueSendsNext)
          )}
          earlier={showOlderHistory ? olderHistory.loadEarlierManually : undefined}
          loading={paging}
          failed={olderHistory.loadFailed}
        >
          {list}
        </NativeChatTurnHistoryScope>
      </NativeChatLiveStepScope>
    </NativeChatLoadedMessagesContext>
  )
}
