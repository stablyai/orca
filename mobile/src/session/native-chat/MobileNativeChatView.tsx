import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { useMobileBotUpdateList } from './transcript/projection/use-mobile-bot-update-list'
import { MobileBotFirstScreen, useMobileBotFirstScreen } from './MobileBotFirstScreen'
import { useMobileBotQuestionAnswering } from './transcript/bot-questions/use-mobile-bot-question-answering'
import type { MobileNativeChatViewProps } from './mobile-native-chat-view-props'
import { useMobileNativeChatItemNavigation } from './transcript/viewport/use-mobile-native-chat-item-navigation'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { useCallback, useContext, useMemo } from 'react'
import { MobileNativeChatBotIdentityContext } from './mobile-native-chat-bot-identity'
import { MobileBotPausedContext } from './use-mobile-paused-bot'
import { nativeChatTaskListPredecessors } from '#shared/native-chat/input/task-lists/native-chat-task-list-history'
import { useMobileNativeChatDisclosures } from './transcript/viewport/mobile-native-chat-disclosure-store'
import { MobileNativeChatListProviders } from './transcript/viewport/MobileNativeChatListProviders'
import { View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'
import { MobileNativeChatReadMark } from './status/MobileNativeChatReadMark'
import { useMobileNativeChatSendAgain } from './composer/delivery/use-mobile-native-chat-send-again'
import { useMobileNativeChatSettlingSend } from './composer/delivery/use-mobile-native-chat-settling-send'
import { MobileNativeChatComposerNotices } from './status/MobileNativeChatComposerNotices'
import { MobileNativeChatStateProvider } from './status/MobileNativeChatStateProvider'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { stylesSheet } from './mobile-native-chat-view-styles'
import { MobileNativeChatRidingColumn } from './composer/menus/MobileNativeChatRidingColumn'
import * as Install from './install/MobileNativeChatInstall'
import { MobileNativeChatEmptyStateView } from './transcript/viewport/MobileNativeChatEmptyStateView'
import { mobileNativeChatListFooter } from './transcript/viewport/mobile-native-chat-list-footer'
import { mobileNativeChatListHeader } from './transcript/viewport/mobile-native-chat-list-header'
import { mobileNativeChatEmptyState } from './transcript/projection/mobile-native-chat-render-data'
import { useMobileNativeChatTransientData } from './transcript/projection/use-mobile-native-chat-transient-data'
import { useMobileNativeChatRowKeys } from './transcript/projection/mobile-native-chat-row-keys'
import { useMobileNativeChatPinchGesture } from './transcript/viewport/mobile-native-chat-pinch-zoom'
import { useNativeChatTextSettings } from './preferences/native-chat-text-settings'
import { useMobileNativeChatTailFollow } from './transcript/viewport/use-mobile-native-chat-tail-follow'
import { useMobileNativeChatTurnDisclosure } from './transcript/turn-state/use-mobile-native-chat-turn-disclosure'
import { mobileNativeChatComposerPlaceholder } from './composer/field/use-mobile-native-chat-input-lease'
import { MobileNativeChatFloatingControls } from './lower-region/MobileNativeChatFloatingControls'
import { MobileNativeChatDraftComposer } from './composer/MobileNativeChatDraftComposer'
import { MobileNativeChatComposerSlot } from './composer/MobileNativeChatComposerSlot'
import { useMobileNativeChatSubagentDrawer } from './use-mobile-native-chat-drawer-prompt'
import { MobileNativeChatPromptCard } from './input/prompts/MobileNativeChatPromptCard'
import { useMobileWorkerApprovalReceiptPlacement } from './transcript/messages/MobileNativeChatWorkerApprovalReceipts'
import type { MobileNativeChatMicProps } from './composer/dictation/MobileNativeChatComposerMic'
import {
  NO_COMPOSER_TRAY,
  type ComposerTrayProps
} from './composer/menus/use-mobile-native-chat-composer-tray'
import { useMobileNativeChatUnderfill } from './transcript/ingestion/use-mobile-native-chat-underfill'
import { MobileNativeChatRowList } from './transcript/MobileNativeChatRowList'
import { useMobileNativeChatRowRenderer } from './transcript/projection/use-mobile-native-chat-row-renderer'
import { MobileNativeChatDeliveryContext } from './transcript/notices/mobile-native-chat-delivery'
import { useMobileNativeChatRefusedSends } from './transcript/notices/use-mobile-native-chat-refused-sends'
import { MobileNativeChatOpenFileContext } from './links/mobile-native-chat-open-file-context'
import { MobileNativeChatChangedFilesCardContext } from './transcript/tool-results/mobile-native-chat-changed-files-card-context'
import { MobileNativeChatSubagentSheetHost } from './transcript/rows/MobileNativeChatSubagentSheetHost'
import { MobileNativeChatDockMotion } from './lower-region/MobileNativeChatDockMotion'
import { MobileNativeChatLowerRegion } from './lower-region/MobileNativeChatLowerRegion'
import { MobileNativeChatQueueAbovePromptContext } from './lower-region/mobile-native-chat-lower-region-context'
import { MobileNativeChatPromptStrip } from './input/prompts/MobileNativeChatPromptStrip'
import { useMobileNativeChatPromptSlot } from './input/prompts/use-mobile-native-chat-prompt-slot'
import { MobileNativeChatOfflineQueue } from './input/queued-messages/MobileNativeChatOfflineQueue'
import { useMobileNativeChatOfflineQueue } from './composer/delivery/use-mobile-native-chat-offline-sends'
import { useMobileNativeChatUnderlay } from './lower-region/mobile-native-chat-underlay'
import { useThemedStyles } from '../../theme/themed-styles'
import { LoadedContent } from '../../components/motion/LoadedContent'
import { useSystemTextScale } from '../../theme/use-system-text-scale'

export type { MobileNativeChatInputLockReason } from './mobile-native-chat-view-props'

type Props = ComposerTrayProps & MobileNativeChatMicProps & MobileNativeChatViewProps

export function MobileNativeChatView({
  itemNavigation,
  messages,
  folded,
  status,
  error,
  readFailedFinally = false,
  onRetryRead,
  clearing = false,
  agent,
  sessionLive,
  agentWorking,
  canStop = agentWorking,
  sendFollowUp,
  awaitingInput = null,
  structuredActivityUi = false,
  turnIndicator = null,
  workingStartedAt,
  settledTurns,
  turnJournal = null,
  showsTurnDiffs = true,
  transcriptLoading = false,
  attentionRead = null,
  receipts = null,
  actionablePromptIds,
  onStop,
  streaming,
  hasMore,
  olderPages = 'idle',
  onLoadEarlier,
  onSend,
  sendSurfaceId,
  sessionId = null,
  pickedTargetSelection,
  getSendCompletionGeneration,
  getComposerEditGeneration,
  pending,
  onWithdrawPending,
  imagePreviewsByMessageId,
  draftKey,
  composerScopeKey,
  onComposerTextChange,
  onAttachImage,
  onPasteImages,
  attachments,
  onRemoveAttachment,
  isAttaching,
  onMicPress,
  micActive,
  micStarting,
  micProcessing,
  dictationMode,
  onMicPressIn,
  onMicPressOut,
  inputLockReason,
  hostOutage = null,
  agentInstall = null,
  startFailure = null,
  sendErrorMessage,
  onClearSendError,
  onDismissSendError,
  failedSend,
  filePaths,
  onNeedFiles,
  fileReference,
  skillDiscovery,
  onNeedSkills,
  sessionOptions,
  contextUsage = null,
  promptSuggestion = null,
  structuredComposer: structured = null,
  ask,
  askKey,
  askWait,
  onDismissAsk,
  onAnswerAsk,
  askPending,
  askSendSource,
  askRequiresTerminal = false,
  onAnswerInTerminal,
  onCancelAsk,
  onCancelPrompt,
  onCollapseAsk,
  onCollapsePrompt,
  collapsedPrompt,
  question,
  onAnswerQuestion,
  questionAttachTo,
  permission,
  workerDock,
  workerApprovals,
  promptKey,
  onRespondPermission,
  composerTray: {
    content: trayContent,
    queueKey,
    composerInputRef: inputRef,
    ...tray
  } = NO_COMPOSER_TRAY,
  onOpenFile,
  keyboardInset = 0,
  subagentScope
}: Props): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const underlay = useMobileNativeChatUnderlay()
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const { fontScale, pinchGesture } = useMobileNativeChatPinchGesture()
  const { font, lineSpacing } = useNativeChatTextSettings()

  const data = useMobileNativeChatTransientData(
    { folded, streaming, pending, imagePreviewsByMessageId },
    sendSurfaceId
  )
  const tail = useMobileNativeChatTailFollow({
    hasItems: data.length > 0,
    scopeKey: sendSurfaceId,
    turnLive: agentWorking === true,
    turnJournal
  })
  const { jumpToTail, sendWithPin, recordScrollMetrics, scrollMayLoadEarlier } = tail

  const hasAttachments = Boolean(attachments?.length || structured?.files.length || isAttaching)
  const {
    promptCardKey,
    collapsed,
    chatHasPrompt,
    promptShown,
    promptCardState,
    promptDeferred,
    promptOwnsInput,
    workerApproval,
    notice,
    banner
  } = useMobileNativeChatPromptSlot(
    { sendSurfaceId, composerScopeKey, draftKey, hasAttachments, micActive, micProcessing },
    { ask, askKey, askRequiresTerminal, permission, promptKey, question, collapsedPrompt },
    { workerApprovals, sendErrorMessage, onDismissSendError },
    inputRef
  )
  const waitingOnYou = chatHasPrompt || awaitingInput != null
  // Lock only terminal-backed Send (shown or deferred): it can answer an agent prompt, while drafting is harmless and structured sends queue.
  const hasPrompt = promptShown || promptDeferred
  const member = isBotGroupMemberSession(sessionId)
  const sendStructured = useMobileNativeChatSettlingSend(onSend, tail.onStructuredSendSettled)
  const sendToHost = structuredActivityUi ? sendStructured : onSend
  const offlineQueue = useMobileNativeChatOfflineQueue({
    scope: draftKey,
    inputLockReason: inputLockReason ?? null,
    held: member || (structuredActivityUi ? status !== 'ready' : waitingOnYou),
    send: sendToHost,
    readTargetSelection: useCallback(() => pickedTargetSelection, [pickedTargetSelection])
  })
  // Typed card fallbacks still need the host's refusal. Never add them to a member's queue.
  const sendMessage = member ? sendToHost : offlineQueue.send
  const handleSend = useCallback(
    async (...send: Parameters<typeof onSend>): Promise<boolean> => {
      // Retire the previous notice before this action can report a new one.
      onClearSendError?.()
      return sendWithPin(() => sendMessage(...send))
    },
    [sendMessage, onClearSendError, sendWithPin]
  )

  const delivery = useMobileNativeChatRefusedSends({
    pending,
    send: waitingOnYou || offlineQueue.composerLock.disabled ? null : handleSend,
    withdraw: onWithdrawPending
  })

  const dictating = Boolean(micActive || micStarting || micProcessing)
  const botPaused = useContext(MobileBotPausedContext)
  const sendDisabled = botPaused !== null || (!structuredActivityUi && hasPrompt)
  const again = useMobileNativeChatSendAgain(handleSend, failedSend, {
    key: draftKey,
    followUp: sendFollowUp ?? null,
    blocked: dictating || sendDisabled || sessionOptions?.controller.pendingId != null
  })
  const questionAnswer = useMobileBotQuestionAnswering(
    again.send,
    { scope: sendSurfaceId, agent, draftKey, inputRef, hasAttachments, dictating },
    !promptOwnsInput && !offlineQueue.composerHidden
  )

  const loadEarlier = useCallback(() => onLoadEarlier?.(), [onLoadEarlier])
  const loadEarlierNearTop = hasMore && olderPages === 'idle' ? loadEarlier : undefined
  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset } = e.nativeEvent
      recordScrollMetrics(e.nativeEvent)
      if (contentOffset.y < 60 && scrollMayLoadEarlier()) {
        loadEarlierNearTop?.()
      }
    },
    [loadEarlierNearTop, scrollMayLoadEarlier, recordScrollMetrics]
  )

  const turnBot = useContext(MobileNativeChatBotIdentityContext)
  const drawsChangedFilesCard = showsTurnDiffs && turnBot === null
  const firstScreen = useMobileBotFirstScreen(
    messages,
    transcriptLoading ? null : turnJournal,
    agentWorking === true
  )
  const turns = useMobileNativeChatTurnDisclosure({
    messages: data,
    enabled: true,
    isWorking: agentWorking === true,
    workingStartedAt,
    settledTurns,
    turnJournal,
    thinking: turnIndicator?.thinking === true,
    activityText: turnIndicator?.activityText ?? null,
    retry: turnIndicator?.retry ?? null,
    stopping: turnIndicator?.stopping === true,
    waitingOnYou,
    receipts,
    scopeKey: sendSurfaceId,
    readerAway: tail.readerAway,
    showsTurnDiffs: drawsChangedFilesCard
  })

  const workerReceipts = useMobileWorkerApprovalReceiptPlacement(turns, workerApprovals?.receipts)
  const rowKeys = useMobileNativeChatRowKeys(folded, messages, sendSurfaceId, turns.presentation)
  const disclosures = useMobileNativeChatDisclosures(sendSurfaceId)
  const taskListPredecessors = useMemo(() => nativeChatTaskListPredecessors(data), [data])
  const renderItem = useMobileNativeChatRowRenderer({
    scope: sendSurfaceId,
    rowKeyOf: rowKeys.keyOf,
    runOwners: rowKeys.runOwners,
    taskListPredecessors,
    fontScale,
    structuredActivityUi,
    turns,
    turnJournal,
    agent,
    receipts,
    actionablePromptIds
  })

  const { list } = useMobileBotUpdateList(turns, renderItem, {
    workerReceipts,
    workerDock,
    fontScale,
    keyOf: rowKeys.keyOf,
    itemNavigation
  })
  const itemJump = useMobileNativeChatItemNavigation({
    navigation: itemNavigation,
    rows: list.rows,
    rowKeys,
    ready: status === 'ready',
    hasMore,
    olderPages,
    loadEarlier,
    tail
  })
  const underfill = useMobileNativeChatUnderfill({
    scopeKey: sendSurfaceId,
    foldedPartialTurnKey: turns.foldedPartialTurnKey,
    oldestItemId: turnJournal?.items[0]?.itemId,
    loadEarlier: loadEarlierNearTop && onLoadEarlier
  })
  const headerHasMore = hasMore && !(underfill.stopped && olderPages === 'idle')
  const header = mobileNativeChatListHeader(headerHasMore, olderPages, loadEarlier, styles, t)
  // Changing text size, face or spacing relays out every row, so preserve the page’s reading anchor.
  const layoutKey = `${useSystemTextScale()}:${fontScale}:${font}:${lineSpacing}`
  // Kept stable, or an unchanged footer would lay the held list out again.
  const readMark = useMemo(
    () => (attentionRead ? <MobileNativeChatReadMark read={attentionRead} /> : null),
    [attentionRead]
  )
  const footer = mobileNativeChatListFooter({
    readMark,
    awaitingInput,
    liveLine: turns.liveLine,
    promptCardState,
    gapAbove: turns.footerGap,
    agent,
    onToggleReasoning: turns.onToggleReasoning,
    fontScale,
    waitingRows: turns.waitingRows,
    renderRow: renderItem
  })
  // A message being sent has already left the box.
  const offlineKeys = offlineQueue.sends.flatMap(({ id, sending }) => (sending ? [] : [id]))
  const dockKey = [promptCardKey, queueKey, ...offlineKeys].join('\0')
  const emptyAgent = pickedTargetSelection?.agent ?? agent
  const emptyState = mobileNativeChatEmptyState(status, emptyAgent, t, error, sessionLive, clearing)

  const composerPlaceholder = mobileNativeChatComposerPlaceholder(
    offlineQueue.lockReason,
    t,
    turnIndicator?.afterStop
  )
  const emptyStateView = !emptyState ? null : agentInstall && status === 'ready' ? (
    <Install.MobileNativeChatInstallHero install={agentInstall} />
  ) : (
    <MobileNativeChatEmptyStateView copy={emptyState} onRetry={onRetryRead} />
  )
  // The open subagent's own prompt is answered in its drawer, so the chat must not draw it too.
  const drawerPrompts = { ask, askKey, promptKey, permission, question, collapsed }
  const sheet = useMobileNativeChatSubagentDrawer(subagentScope, sendSurfaceId, drawerPrompts)
  const { subagents, openSubagent, drawer } = sheet
  const promptCard = (
    <MobileNativeChatPromptCard
      key={promptKey ?? undefined}
      answering={drawer.inDrawer || (promptOwnsInput && keyboardInset > 0)}
      {...{ askPending, askSendSource, ask, askKey, onDismissAsk, onAnswerAsk }}
      {...{ sendSurfaceId, sessionId, askWait, onCancelAsk, onCancelPrompt, onCollapseAsk }}
      requiresTerminal={askRequiresTerminal}
      {...{ permission, onRespondPermission, question, onAnswerQuestion, onCollapsePrompt }}
      {...{ questionAttachTo, onAnswerInTerminal, notice, collapsedPrompt: collapsed }}
      autoFocus={drawer.autoFocus}
    />
  )

  const stateCard = (
    <MobileNativeChatComposerNotices
      onDismissError={onDismissSendError ?? onClearSendError}
      {...{ sendAgain: again.sendAgain, onCoverError: failedSend?.cover }}
    />
  )

  // The queue sits above a shown prompt card in a closed box, rather than tucking into the composer.
  const lowerContent = (
    <>
      <MobileNativeChatPromptStrip prompt={drawer.chatStrip} />
      <MobileNativeChatPromptStrip prompt={workerApproval.strip} />
      <MobileNativeChatQueueAbovePromptContext value={promptShown || workerApproval.card !== null}>
        {trayContent}
        <MobileNativeChatOfflineQueue {...{ queue: offlineQueue, agent, sessionId, hostOutage }} />
        {stateCard}
      </MobileNativeChatQueueAbovePromptContext>
      {workerApproval.card}
      {drawer.inDrawer ? null : promptCard}
      <Install.MobileNativeChatInstallStrip install={agentInstall} emptyChat={data.length === 0} />
      <MobileNativeChatComposerSlot
        {...{ hidden: promptOwnsInput || offlineQueue.composerHidden, readOnly: member }}
        dimmed={agentInstall !== null}
      >
        {questionAnswer.strip}
        <MobileNativeChatDraftComposer
          draftScopeKey={composerScopeKey}
          structured={structuredActivityUi ? structured : null}
          {...{ draftKey, sendSurfaceId, readOnly: member, sendRef: again.sendRef }}
          {...{ onChangeText: onComposerTextChange, onSend: questionAnswer.send }}
          {...{ getSendCompletionGeneration, getComposerEditGeneration, inputRef, sendFollowUp }}
          {...{ steerHead: tray.steerHead, agent, sessionOptions, contextUsage }}
          {...{ onAttachImage, onPasteImages, attachments, onRemoveAttachment }}
          {...{ isAttaching, onMicPress, micActive, micStarting, micProcessing }}
          {...{ dictationMode, onMicPressIn, onMicPressOut }}
          {...{ ...offlineQueue.composerLock, ...Install.mobileInstallComposerLock(agentInstall) }}
          {...{ sendDisabled, placeholder: questionAnswer.placeholder ?? composerPlaceholder }}
          promptSuggestion={hasPrompt || offlineQueue.sends.length ? null : promptSuggestion}
          {...{ filePaths, onNeedFiles, fileReference, skillDiscovery, onNeedSkills }}
          stop={canStop ? { onStop, held: turnIndicator?.stopRequestInFlight === true } : null}
        />
      </MobileNativeChatComposerSlot>
    </>
  )

  const botCards = { typed: handleSend, sessionId, fontScale, answering: questionAnswer.control }
  const transcript =
    status === 'loading' && data.length === 0 ? (
      <MobileStateView
        loading
        title={t('session.nativeChatView.loading', 'Loading conversation…')}
      />
    ) : firstScreen ? (
      <MobileBotFirstScreen firstScreen={firstScreen} />
    ) : (
      <View ref={underlay.wrapRef} style={styles.listWrap}>
        <LoadedContent fill>
          <MobileNativeChatListProviders
            {...{ disclosures, layoutKey, rowKeys, workerReceipts, openSubagent, botCards }}
          >
            <MobileNativeChatChangedFilesCardContext value={drawsChangedFilesCard}>
              <View ref={underlay.holderRef} style={underlay.holderStyle ?? styles.listFill}>
                <MobileNativeChatRowList
                  {...list}
                  {...{ tail, rowKeys, footer, emptyStateView, onScroll, layoutKey }}
                  {...{ header, hasHeader: hasMore === true, onNearTop: loadEarlierNearTop }}
                  onUnderfilled={underfill.fill}
                  turnEnds={turns.turnEnds}
                  onStepsLeft={turns.onStepsLeft}
                  {...{ roots: disclosures.roots, contentContainerStyle: styles.listContent }}
                  {...{ itemJump, pinchGesture, promptCardState }}
                />
              </View>
            </MobileNativeChatChangedFilesCardContext>
          </MobileNativeChatListProviders>
          <MobileNativeChatFloatingControls
            canvasFades
            {...{ showJumpToTail: tail.showJumpToTail, onJumpToTail: jumpToTail }}
          />
        </LoadedContent>
      </View>
    )

  const body = (
    <MobileNativeChatDeliveryContext.Provider value={delivery}>
      {transcript}
    </MobileNativeChatDeliveryContext.Provider>
  )

  return (
    <MobileNativeChatOpenFileContext value={onOpenFile}>
      <GestureHandlerRootView style={styles.gestureRoot}>
        <MobileNativeChatSubagentSheetHost
          {...{ subagents, fontScale, conversation: folded }}
          prompts={{ receipts, actionablePromptIds, ...drawer.forSheet(promptCard) }}
          history={{ header, onLoadEarlier: loadEarlierNearTop }}
        />
        <MobileNativeChatRidingColumn
          testID="native-chat-view"
          style={styles.root}
          keyboardLift={keyboardInset}
          floor={insets.bottom}
          isFollowing={tail.pageListProps.isFollowing}
        >
          <MobileNativeChatStateProvider
            {...{ lockReason: offlineQueue.lockReason, waitingText: composerPlaceholder }}
            {...{ hostOutage, messages, error: banner }}
            startFailure={agentInstall ? null : startFailure}
          >
            {readFailedFinally && emptyStateView ? (
              <>
                {emptyStateView}
                {stateCard}
              </>
            ) : (
              <>
                {body}
                <MobileNativeChatDockMotion
                  scope={sendSurfaceId}
                  dock={dockKey}
                  markRows={tail.markRows}
                />
                <MobileNativeChatLowerRegion
                  scopeKey={sendSurfaceId}
                  composerPresent={!promptOwnsInput}
                >
                  {lowerContent}
                </MobileNativeChatLowerRegion>
              </>
            )}
          </MobileNativeChatStateProvider>
        </MobileNativeChatRidingColumn>
      </GestureHandlerRootView>
    </MobileNativeChatOpenFileContext>
  )
}
