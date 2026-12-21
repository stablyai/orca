import { useMobileBotUpdateList } from './transcript/projection/use-mobile-bot-update-list'
import { MobileBotFirstScreen, useMobileBotFirstScreen } from './MobileBotFirstScreen'
import { MobileBotCardSendContext } from './transcript/bot-cards/mobile-bot-card-host'
import { mobileNativeChatOtherBotCard } from './transcript/bot-cards/mobile-native-chat-bot-cards'
import { MobileMarkdownBotCardContext } from '../../components/markdown/blocks/mobile-markdown-bot-card-context'
import type { NativeChatDirectiveBotCard } from '../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import type { MobileNativeChatViewProps } from './mobile-native-chat-view-props'
import { useMobileNativeChatItemNavigation } from './transcript/viewport/use-mobile-native-chat-item-navigation'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { useCallback, useContext, useMemo } from 'react'
import { MobileNativeChatBotIdentityContext } from './mobile-native-chat-bot-identity'
import { nativeChatTaskListPredecessors } from '../../../../src/shared/native-chat/input/task-lists/native-chat-task-list-history'
import {
  MobileNativeChatDisclosureContext,
  useMobileNativeChatDisclosures
} from './transcript/viewport/mobile-native-chat-disclosure-store'
import { type NativeScrollEvent, type NativeSyntheticEvent, View } from 'react-native'
import { MobileNativeChatSendErrorBanner } from './status/MobileNativeChatSendErrorBanner'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileNativeChatInputLockStatus } from './composer/field/MobileNativeChatInputLockStatus'
import { stylesSheet } from './mobile-native-chat-view-styles'
import { MobileNativeChatComposerMenuHost } from './composer/menus/MobileNativeChatComposerMenuHost'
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
import { MobileNativeChatPromptCard } from './input/prompts/MobileNativeChatPromptCard'
import {
  MobileWorkerApprovalReceiptsContext,
  useMobileWorkerApprovalReceiptPlacement
} from './transcript/messages/MobileNativeChatWorkerApprovalReceipts'
import type { MobileNativeChatMicProps } from './composer/dictation/MobileNativeChatComposerMic'
import {
  NO_COMPOSER_TRAY,
  type ComposerTrayProps
} from './composer/menus/use-mobile-native-chat-composer-tray'
import { MobileNativeChatScrollRootsBoundary } from './transcript/viewport/MobileNativeChatScrollRootsBoundary'
import { MobileNativeChatRowList } from './transcript/MobileNativeChatRowList'
import { useMobileNativeChatRowRenderer } from './transcript/projection/use-mobile-native-chat-row-renderer'
import { MobileNativeChatOpenFileContext } from './links/mobile-native-chat-open-file-context'
import { MobileNativeChatLowerRegion } from './lower-region/MobileNativeChatLowerRegion'
import { MobileNativeChatQueueAbovePromptContext } from './lower-region/mobile-native-chat-lower-region-context'
import { MobileNativeChatPromptStrip } from './input/prompts/MobileNativeChatPromptStrip'
import { useMobileNativeChatPromptSlot } from './input/prompts/use-mobile-native-chat-prompt-slot'
import { MobileNativeChatOfflineQueue } from './input/queued-messages/MobileNativeChatOfflineQueue'
import { useMobileNativeChatOfflineQueue } from './composer/delivery/use-mobile-native-chat-offline-sends'
import { useMobileNativeChatSwarmSheet } from './composer/commands/use-mobile-native-chat-swarm-sheet'
import { useThemedStyles } from '../../theme/themed-styles'

export type { MobileNativeChatInputLockReason } from './mobile-native-chat-view-props'

type Props = ComposerTrayProps & MobileNativeChatMicProps & MobileNativeChatViewProps

export function MobileNativeChatView(props: Props): React.JSX.Element {
  const {
    itemNavigation,
    messages,
    folded,
    status,
    error,
    readFailedFinally = false,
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
    transcriptLoading = false,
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
    pending,
    imagePreviewsByMessageId,
    draftKey,
    composerScopeKey,
    onComposerTextChange,
    attachments,
    isAttaching,
    micActive,
    micProcessing,
    inputLockReason,
    hostOutage = null,
    sendErrorMessage,
    onClearSendError,
    onDismissSendError,
    promptSuggestion = null,
    structuredComposer: structured = null,
    ask,
    askKey,
    askRequiresTerminal = false,
    collapsedPrompt,
    question,
    permission,
    workerDock,
    workerApprovals,
    promptKey,
    composerTray: { content: trayContent, composerInputRef: inputRef, ...tray } = NO_COMPOSER_TRAY,
    onOpenFile,
    keyboardInset = 0
  } = props
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const bottomPad = keyboardInset > 0 ? keyboardInset + insets.bottom : insets.bottom
  const rootStyle = [styles.root, { paddingBottom: bottomPad }]
  const { fontScale, pinchGesture } = useMobileNativeChatPinchGesture()
  const { font, lineSpacing } = useNativeChatTextSettings()

  const data = useMobileNativeChatTransientData(
    { folded, streaming, pending, imagePreviewsByMessageId },
    sendSurfaceId
  )
  const tail = useMobileNativeChatTailFollow({ hasItems: data.length > 0, scopeKey: sendSurfaceId })
  const { jumpToTail, recordScrollMetrics, scrollMayLoadEarlier } = tail

  const hasAttachments = Boolean(attachments?.length || structured?.files.length || isAttaching)
  const {
    collapsed,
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
  // Lock only terminal-backed Send (shown or deferred): it can answer an agent prompt, while drafting is harmless and structured sends queue.
  const expandedPromptOwnsSend = !structuredActivityUi && (promptShown || promptDeferred)
  const offlineQueue = useMobileNativeChatOfflineQueue({
    scope: draftKey,
    inputLockReason: inputLockReason ?? null,
    held: structuredActivityUi
      ? status !== 'ready'
      : (ask ?? permission ?? question ?? collapsedPrompt ?? awaitingInput) != null,
    send: onSend,
    readTargetSelection: useCallback(() => pickedTargetSelection, [pickedTargetSelection])
  })
  const swarm = useMobileNativeChatSwarmSheet(props)
  const handleSend = useCallback(
    async (...send: Parameters<typeof onSend>): Promise<boolean> => {
      // Retire the previous notice before this action can report a new one.
      onClearSendError?.()
      if (swarm.interceptSwarmBoardCommand(send[0])) {
        return true
      }
      const accepted = await offlineQueue.send(...send)
      if (!accepted) {
        return false
      }
      jumpToTail()
      return true
    },
    [offlineQueue.send, onClearSendError, jumpToTail, swarm.interceptSwarmBoardCommand]
  )

  // A bot card's answer: a card answer on hosts that take one, else typed.
  const sendFromCard = useMemo(() => ({ typed: handleSend, sessionId }), [handleSend, sessionId])
  const drawReplyCard = useCallback(
    (card: NativeChatDirectiveBotCard) =>
      mobileNativeChatOtherBotCard(card, { cardId: '', timestamp: null, fallback: '', fontScale }),
    [fontScale]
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
    lineYields: ask != null || permission != null || question != null,
    receipts,
    scopeKey: sendSurfaceId,
    showsTurnDiffs: turnBot === null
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
  const { list } = useMobileBotUpdateList(turns, renderItem, disclosures, {
    workerReceipts,
    workerDock,
    fontScale,
    releaseFollow: tail.releaseFollow,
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
  const header = mobileNativeChatListHeader(hasMore, olderPages, loadEarlier, styles, t)
  // Changing text size, face or spacing relays out every row, so preserve the page’s reading anchor.
  const layoutKey = `${fontScale}:${font}:${lineSpacing}`
  const footer = mobileNativeChatListFooter({
    awaitingInput,
    liveLine: turns.liveLine,
    gapAbove: turns.footerGap,
    agent,
    onToggleReasoning: turns.onToggleReasoning,
    fontScale,
    waitingRows: turns.waitingRows,
    renderRow: renderItem
  })
  const emptyAgent = pickedTargetSelection?.agent ?? agent
  const emptyState = mobileNativeChatEmptyState(status, emptyAgent, t, error, sessionLive, clearing)

  const composerPlaceholder = mobileNativeChatComposerPlaceholder(
    offlineQueue.lockReason,
    t,
    turnIndicator?.afterStop
  )
  const emptyStateView = emptyState ? <MobileNativeChatEmptyStateView copy={emptyState} /> : null

  // The queue sits above a shown prompt card in a closed box, rather than tucking into the composer.
  const lowerContent = (
    <>
      <MobileNativeChatPromptStrip prompt={collapsed ?? workerApproval.strip} />
      <MobileNativeChatInputLockStatus
        lockReason={offlineQueue.lockReason}
        waitingText={composerPlaceholder}
        hostOutage={hostOutage}
      />
      <MobileNativeChatSendErrorBanner message={banner} onDismiss={onDismissSendError} />
      <MobileNativeChatQueueAbovePromptContext value={promptShown}>
        {swarm.strip}
        {trayContent}
        <MobileNativeChatOfflineQueue queue={offlineQueue} agent={agent} sessionId={sessionId} />
      </MobileNativeChatQueueAbovePromptContext>
      {workerApproval.card}
      <MobileNativeChatPromptCard
        key={promptKey ?? undefined}
        answering={promptOwnsInput && keyboardInset > 0}
        requiresTerminal={askRequiresTerminal}
        collapsedPrompt={collapsed}
        askPending={props.askPending}
        askSendSource={props.askSendSource}
        onDismissAsk={props.onDismissAsk}
        onAnswerAsk={props.onAnswerAsk}
        onCancelAsk={props.onCancelAsk}
        onCancelPrompt={props.onCancelPrompt}
        onCollapseAsk={props.onCollapseAsk}
        onRespondPermission={props.onRespondPermission}
        onAnswerQuestion={props.onAnswerQuestion}
        onCollapsePrompt={props.onCollapsePrompt}
        questionAttachTo={props.questionAttachTo}
        onAnswerInTerminal={props.onAnswerInTerminal}
        {...{ ask, askKey, permission, question, notice }}
      />
      <View style={promptOwnsInput || offlineQueue.composerHidden ? styles.hidden : undefined}>
        <MobileNativeChatDraftComposer
          draftScopeKey={composerScopeKey}
          structured={structuredActivityUi ? structured : null}
          onChangeText={onComposerTextChange}
          onSend={handleSend}
          steerHead={tray.steerHead}
          sendDisabled={expandedPromptOwnsSend}
          placeholder={composerPlaceholder}
          promptSuggestion={
            !promptShown && !promptDeferred && offlineQueue.sends.length === 0
              ? promptSuggestion
              : null
          }
          stop={canStop ? { onStop, held: turnIndicator?.stopRequestInFlight === true } : null}
          getSendCompletionGeneration={props.getSendCompletionGeneration}
          getComposerEditGeneration={props.getComposerEditGeneration}
          sessionOptions={props.sessionOptions}
          contextUsage={props.contextUsage ?? null}
          onAttachImage={props.onAttachImage}
          onPasteImages={props.onPasteImages}
          onRemoveAttachment={props.onRemoveAttachment}
          onMicPress={props.onMicPress}
          micStarting={props.micStarting}
          dictationMode={props.dictationMode}
          onMicPressIn={props.onMicPressIn}
          onMicPressOut={props.onMicPressOut}
          filePaths={props.filePaths}
          onNeedFiles={props.onNeedFiles}
          fileReference={props.fileReference}
          skillDiscovery={props.skillDiscovery}
          onNeedSkills={props.onNeedSkills}
          {...{ draftKey, sendSurfaceId, inputRef, sendFollowUp, agent, attachments, isAttaching }}
          {...{ micActive, micProcessing, ...offlineQueue.composerLock }}
        />
      </View>
    </>
  )

  if (readFailedFinally && emptyStateView) {
    return <View style={rootStyle}>{emptyStateView}</View>
  }

  const body =
    status === 'loading' && messages.length === 0 ? (
      <MobileStateView
        loading
        title={t('session.nativeChatView.loading', 'Loading conversation…')}
      />
    ) : firstScreen ? (
      <MobileBotFirstScreen firstScreen={firstScreen} />
    ) : (
      <View style={styles.listWrap}>
        <MobileNativeChatDisclosureContext.Provider value={disclosures}>
          <MobileBotCardSendContext.Provider value={sendFromCard}>
            <MobileMarkdownBotCardContext.Provider value={drawReplyCard}>
              <MobileNativeChatScrollRootsBoundary
                {...{ rowKeys, layoutKey, roots: disclosures.roots }}
                runPlacements={rowKeys.runPlacements}
              >
                <MobileWorkerApprovalReceiptsContext value={workerReceipts}>
                  <MobileNativeChatRowList
                    {...list}
                    {...{ tail, rowKeys, footer, emptyStateView, onScroll, layoutKey }}
                    {...{ header, hasHeader: hasMore === true, onNearTop: loadEarlierNearTop }}
                    {...{ roots: disclosures.roots, contentContainerStyle: styles.listContent }}
                    {...{ itemJump, pinchGesture, promptCardState }}
                  />
                </MobileWorkerApprovalReceiptsContext>
              </MobileNativeChatScrollRootsBoundary>
            </MobileMarkdownBotCardContext.Provider>
          </MobileBotCardSendContext.Provider>
        </MobileNativeChatDisclosureContext.Provider>
        <MobileNativeChatFloatingControls
          canvasFades
          {...{ showJumpToTail: tail.showJumpToTail, onJumpToTail: jumpToTail }}
        />
      </View>
    )

  return (
    <MobileNativeChatOpenFileContext value={onOpenFile}>
      <GestureHandlerRootView style={styles.gestureRoot}>
        <MobileNativeChatComposerMenuHost testID="native-chat-view" style={rootStyle}>
          {body}
          <MobileNativeChatLowerRegion scopeKey={sendSurfaceId} composerPresent={!promptOwnsInput}>
            {lowerContent}
          </MobileNativeChatLowerRegion>
          {swarm.sheet}
        </MobileNativeChatComposerMenuHost>
      </GestureHandlerRootView>
    </MobileNativeChatOpenFileContext>
  )
}
