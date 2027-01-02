import { MobileNativeChatLiveSheetProvider } from './input/live-rail/mobile-native-chat-live-sheet-context'
import { MobileNativeChatLaunchedTasksProvider } from './transcript/tool-results/mobile-native-chat-launched-tasks'
import type { ChatAccountSignIn } from '../../accounts/sign-in/use-chat-account-sign-in'
import { chatPeopleSeed, slackPeopleOf } from '#shared/connectors/slack-mention-tokens'
import { MobileQueuedMessageComposerContext } from './input/queued-messages/mobile-queued-message-composer-context'
import { nativeChatInvocations } from '#shared/native-chat/input/commands/native-chat-skill-visibility'
import { MobileNativeChatInvocationsContext } from './transcript/message-content/MobileNativeChatProse'
import { MobileMarkdownSlackPeopleContext } from '../../components/markdown/parsing/mobile-markdown-mentions'
import { useCallback, useContext, useLayoutEffect, useMemo, useRef } from 'react'
import { StyleSheet, View } from 'react-native'
import { MobileNativeChatView, type MobileNativeChatInputLockReason } from './MobileNativeChatView'
import { useMobileStreamedTranscript } from './transcript/ingestion/mobile-streamed-reply'
import { useMobileNativeChatProjection } from './transcript/projection/use-mobile-native-chat-projection'
import { useMobileNativeChatStartFailure } from './status/use-mobile-native-chat-start-failure'
import { useMobileNativeChatDockedTaskList } from './input/tasks/use-mobile-native-chat-docked-task-list'
import type { MobileNativeChatImageAttachments } from './composer/attachments/use-mobile-native-chat-image-attachments'
import type { MobileNativeChatController } from './mobile-native-chat-controller-contract'
import { useMobileNativeChatFiles } from './links/use-mobile-native-chat-files'
import type { MobileNativeChatStructuredComposer } from './composer/commands/mobile-native-chat-structured-composer'
import { useMobileNativeChatControllerTray } from './composer/menus/use-mobile-native-chat-controller-tray'
import { MobileAgentMessageContext } from './transcript/agent-messages/mobile-agent-message-context'
import { useMobileNativeChatVisualRenderer } from './visual/MobileNativeChatVisual'
import { MobileNativeChatVisualContext } from './visual/mobile-native-chat-visual-context'
import { MobileNativeChatRootItemSourceContext } from './transcript/projection/mobile-native-chat-item-read'
import {
  useMobileNativeChatDetailSource,
  useMobileNativeChatMessageDetail
} from './transcript/projection/use-mobile-native-chat-message-detail'
import {
  MobileNativeChatReplyRevealsContext,
  useMobileNativeChatReplyReveals
} from './transcript/tool-results/mobile-native-chat-reply-reveals'
import { MobileNativeChatReplySheetsProvider } from './transcript/message-actions/MobileNativeChatReplySheets'
import { MobileNativeChatRowOverlaysHost } from './transcript/message-actions/MobileNativeChatRowOverlaysHost'
import type { MobileLinkOpenMode } from '../../storage/preferences'
import { nativeChatAskRequiresTerminal } from '../../../../src/shared/native-chat/native-chat-agent-support'
import { useMobileTuiAgentLabel } from '../../agents/use-mobile-tui-agent-label'
import { MobileNativeChatNoticeContext } from './transcript/notices/mobile-native-chat-notice-context'
import { useMobileChatCliUpdate } from './transcript/notices/use-mobile-chat-cli-update'
import { useMobileChatAccountSheets } from './transcript/notices/MobileChatProviderAccountSheet'
import type { MobileNativeChatImageSource } from './visual/mobile-native-chat-image-preview'
import type { MobileNativeChatFailedSend } from './composer/delivery/use-mobile-native-chat-send-error'
import type { MobileNativeChatHostOutage } from './status/mobile-native-chat-host-outage'
import { MobileMarkdownLinksContext } from '../../components/markdown/links/mobile-markdown-links-context'
import type { MobileAgentInstall } from './install/use-mobile-agent-install'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileNativeChatAgentNotice } from './status/mobile-native-chat-agent-presence-copy'

export type MobileNativeChatOverlayProps = {
  controller: MobileNativeChatController
  imageSource?: MobileNativeChatImageSource
  hostId?: string
  executionHost?: string
  /** The workspace's folder on its host; null until known, which leaves chat paths unchecked. */
  worktreePath: string | null
  worktreeHostId?: string | null
  connState: ConnectionState
  activeSessionTabId?: string | null
  /** `cwd` is the folder the chat runs in when its host pinned a workspace sub-folder. */
  /** Absent where this chat can't open files, so nothing offers to. */
  onOpenFile?: (pathText: string, cwd?: string) => void
  images: MobileNativeChatImageAttachments
  structuredComposer?: MobileNativeChatStructuredComposer | null
  onMicPress: (() => void) | undefined
  micActive: boolean
  micStarting: boolean
  micProcessing: boolean
  dictationMode: string | undefined
  onMicPressIn: () => void
  onMicPressOut: () => void
  inputLockReason: MobileNativeChatInputLockReason | null
  sendErrorMessage: string | null
  onClearSendError: () => void
  failedSend: MobileNativeChatFailedSend
  /** Stable host/worktree/tab identity for accepted-send completion fencing. */
  sendSurfaceId: string
  sessionId: string | null
  getSendCompletionGeneration: () => number
  keyboardInset: number
  /** The Orca host that runs this chat, named for notices; null when unnamed. */
  hostName: string | null
  /** Opens the accounts of the host that runs this chat; absent when the phone can't reach them. */
  onOpenAccounts?: () => void
  /** Signs the chat's managed account in again on its host; absent where the phone can't. */
  accountSignIn?: ChatAccountSignIn
  onToast?: (message: string, durationMs?: number) => void
  /** Opens tapped links in Orca's browser; absent where the host can't open a browser tab. */
  onOpenUrlInOrca?: (url: string) => void
  linkOpenMode: MobileLinkOpenMode
  /** Opens a host terminal tab in this chat's workspace running `command`. */
  onRunInTerminal: (command: string) => void
  hostOutage?: MobileNativeChatHostOutage | null
  agentInstall?: MobileAgentInstall | null
}

export function MobileNativeChatOverlayContent({
  controller,
  imageSource,
  hostId,
  executionHost,
  worktreePath,
  worktreeHostId,
  connState,
  activeSessionTabId,
  onOpenFile,
  images,
  structuredComposer = null,
  onMicPress,
  micActive,
  micStarting,
  micProcessing,
  dictationMode,
  onMicPressIn,
  onMicPressOut,
  inputLockReason,
  sendErrorMessage,
  onClearSendError,
  failedSend,
  sendSurfaceId,
  sessionId,
  getSendCompletionGeneration,
  keyboardInset,
  hostName,
  onOpenUrlInOrca,
  linkOpenMode,
  onRunInTerminal,
  hostOutage = null,
  agentInstall = null,
  onOpenAccounts,
  accountSignIn,
  onToast
}: MobileNativeChatOverlayProps): React.JSX.Element {
  const session = controller.nativeChatSession
  const { messages, turnJournal } = useMobileStreamedTranscript(
    controller.nativeChatStreamedReply,
    { messages: session.messages, turnJournal: controller.nativeChatTurnJournal }
  )
  const agent = controller.nativeChatAgent ?? ''
  const agentNotice = useMobileNativeChatAgentNotice(controller, activeSessionTabId, sessionId)
  const itemSource = controller.nativeChatItemSource
  const fullContent = useMobileNativeChatMessageDetail(messages, itemSource)
  const seed = useMemo(() => chatPeopleSeed(session.askers), [session.askers])
  const slackPeople = useMemo(() => slackPeopleOf(messages, seed), [messages, seed])
  const sessionCommands = controller.nativeChatSessionCommands.commands
  const invocations = useMemo(
    () => nativeChatInvocations(controller.nativeChatAgent, sessionCommands),
    [controller.nativeChatAgent, sessionCommands]
  )
  const projected = useMobileNativeChatProjection(
    fullContent.messages,
    agent,
    [
      sendSurfaceId,
      sessionId,
      controller.nativeChatItemSource?.client,
      controller.nativeChatItemSource?.sessionId
    ],
    controller.nativeChatShowsCiResultLines
  )
  const { rows: folded, startFailure } = useMobileNativeChatStartFailure(projected, messages, {
    structured: turnJournal !== null,
    failedId: controller.nativeChatStartFailureId
  })
  const taskList = useMobileNativeChatDockedTaskList(folded, turnJournal)
  const streaming = controller.nativeChatStreamingText ?? null
  const senderSource = useContext(MobileAgentMessageContext)
  const dockWorkers = controller.nativeChatWorkerDock
  useLayoutEffect(() => senderSource?.updateDock(dockWorkers), [senderSource, dockWorkers])
  useLayoutEffect(() => () => senderSource?.updateDock(), [senderSource])
  const composerTray = useMobileNativeChatControllerTray(controller, taskList)
  const visuals = useMobileNativeChatVisualRenderer(controller.nativeChatVisualSource)
  const replyReveals = useMobileNativeChatReplyReveals(folded, streaming !== null, sendSurfaceId)
  const detailSource = useMobileNativeChatDetailSource(itemSource, fullContent.detail)
  const { mentionFiles, markdownLinks, openFile } = useMobileNativeChatFiles({
    controller,
    hostId,
    executionHost,
    worktreePath,
    worktreeHostId,
    imageSource,
    connState,
    onOpenFile
  })
  const queuedComposerContext = useMemo(
    () => ({
      agent,
      structured: structuredComposer ?? null,
      phoneAttachments: images.phoneAttachments,
      interactionModeSupported: controller.nativeChatSessionOptions?.controller.snapshot.some(
        (entry) => entry.id === 'interactionMode'
      ),
      skillDiscovery: controller.nativeChatSkills,
      onNeedSkills: controller.loadNativeChatSkills,
      ...mentionFiles,
      onError: (message: string) => controller.reportQueuedEditError?.(message),
      onMicPress,
      micActive,
      micStarting,
      micProcessing,
      dictationMode,
      onMicPressIn,
      onMicPressOut
    }),
    [
      agent,
      structuredComposer,
      images.phoneAttachments,
      controller.nativeChatSessionOptions,
      controller.nativeChatSkills,
      controller.loadNativeChatSkills,
      mentionFiles,
      controller.reportQueuedEditError,
      onMicPress,
      micActive,
      micStarting,
      micProcessing,
      dictationMode,
      onMicPressIn,
      onMicPressOut
    ]
  )
  // Why a ref: rows read this through context, and the route's callback changes every render.
  const runInTerminalRef = useRef(onRunInTerminal)
  useLayoutEffect(() => {
    runInTerminalRef.current = onRunInTerminal
  }, [onRunInTerminal])
  const runInTerminal = useCallback((command: string) => runInTerminalRef.current(command), [])
  const t = useMobileTranslation()
  const continuation = controller.nativeChatInterruptedContinue
  const usageLimit = controller.nativeChatUsageLimit
  const host = { hostId, client: imageSource?.client ?? null, connState }
  const accounts = useMobileChatAccountSheets(agent, host, usageLimit, onOpenAccounts, onToast)
  const cliUpdate = useMobileChatCliUpdate({ client: imageSource?.client ?? null, connState })
  const backgroundWork = controller.nativeChatBackgroundTasks?.view.holdsWork === true
  const { client = null, worktreeId } = imageSource ?? {}
  const connected = connState === 'connected'
  const modelCli = useMemo(
    () => (hostId && worktreeId ? { client, hostId, worktreeId, connected } : null),
    [client, hostId, worktreeId, connected]
  )
  const agentName = useMobileTuiAgentLabel(agent)
  const noticeView = useMemo(
    () => ({
      hostName,
      view: 'chat' as const,
      ...(agent ? { agent } : {}),
      ...(agentName ? { agentName } : {}),
      onRunInTerminal: runInTerminal,
      usageLimit,
      unresolvedFailureRows: controller.nativeChatUnresolvedFailureRows,
      ...accounts.links,
      ...(onToast ? { toast: onToast } : {}),
      ...(accountSignIn ? { accountSignIn } : {}),
      ...(cliUpdate ? { cliUpdate } : {}),
      backgroundWork,
      modelCli,
      ...(continuation
        ? {
            continuation: {
              ...continuation,
              // A Continue tap is the person's newer action, so it clears the composer's error.
              continueNow: () => {
                onClearSendError()
                continuation.continueNow()
              }
            }
          }
        : {})
    }),
    [
      hostName,
      agent,
      agentName,
      continuation,
      onClearSendError,
      runInTerminal,
      usageLimit,
      controller.nativeChatUnresolvedFailureRows,
      accounts.links,
      onToast,
      accountSignIn,
      cliUpdate,
      backgroundWork,
      modelCli
    ]
  )
  const continueFailed = sendErrorMessage === null && continuation?.failed === true
  const chat = (
    <MobileNativeChatRowOverlaysHost
      conversation={{ surfaceId: sendSurfaceId, sessionId }}
      imageSource={imageSource}
      onOpenUrlInOrca={onOpenUrlInOrca}
      linkOpenMode={linkOpenMode}
      rewind={controller.nativeChatRewind}
      rewindUnavailable={controller.nativeChatRewindUnavailable}
      editDraft={controller.chatDraftKey ? controller.setChatComposerText : undefined}
    >
      <MobileMarkdownLinksContext.Provider value={markdownLinks}>
        <MobileQueuedMessageComposerContext.Provider value={queuedComposerContext}>
          <View style={styles.overlay}>
            <MobileNativeChatVisualContext.Provider value={visuals}>
              <MobileNativeChatRootItemSourceContext.Provider value={detailSource}>
                <MobileNativeChatReplyRevealsContext.Provider value={replyReveals}>
                  <MobileNativeChatNoticeContext.Provider value={noticeView}>
                    <MobileNativeChatView
                      itemNavigation={session.itemNavigation}
                      messages={messages}
                      folded={folded}
                      status={session.status}
                      error={session.error}
                      readFailedFinally={session.readFailedFinally === true}
                      onRetryRead={session.retryRead}
                      clearing={session.clearing === true}
                      agent={controller.nativeChatAgent}
                      sessionLive={controller.nativeChatSessionLive}
                      agentWorking={controller.nativeChatTurnActive}
                      awaitingInput={controller.nativeChatAwaitingInput}
                      canStop={controller.nativeChatCanStop}
                      sendFollowUp={controller.nativeChatSendFollowUp}
                      structuredActivityUi={controller.nativeChatStructured}
                      turnIndicator={controller.nativeChatTurnIndicator}
                      workingStartedAt={controller.nativeChatWorkingStartedAt}
                      settledTurns={controller.nativeChatSettledTurns}
                      turnJournal={turnJournal}
                      showsTurnDiffs={controller.nativeChatShowsTurnDiffs}
                      transcriptLoading={session.transcriptLoading}
                      attentionRead={controller.nativeChatAttentionRead}
                      receipts={controller.nativeChatReceipts}
                      actionablePromptIds={controller.nativeChatActionablePromptIds}
                      streaming={streaming}
                      onStop={controller.handleNativeChatStop}
                      ask={controller.nativeChatAsk}
                      askPending={controller.nativeChatAskPending}
                      askSendSource={controller.nativeChatAskSendSource}
                      askKey={controller.nativeChatAskKey}
                      askWait={controller.nativeChatAskWait}
                      promptKey={controller.nativeChatPromptKey}
                      onDismissAsk={controller.dismissNativeChatAsk}
                      onAnswerAsk={controller.handleNativeChatAnswerAsk}
                      askRequiresTerminal={
                        !controller.nativeChatStructured && nativeChatAskRequiresTerminal(agent)
                      }
                      onAnswerInTerminal={
                        activeSessionTabId
                          ? () => controller.setTabView(activeSessionTabId, 'terminal')
                          : undefined
                      }
                      onCancelAsk={controller.handleNativeChatCancelAsk}
                      onCancelPrompt={controller.handleNativeChatCancelPrompt}
                      onCollapseAsk={controller.collapseNativeChatAsk}
                      onCollapsePrompt={controller.collapseNativeChatPrompt}
                      collapsedPrompt={controller.nativeChatCollapsedPrompt}
                      question={controller.nativeChatQuestion}
                      onAnswerQuestion={controller.handleNativeChatQuestionAnswer}
                      questionAttachTo={controller.nativeChatQuestionAttachTo}
                      permission={controller.nativeChatPermission}
                      workerDock={dockWorkers}
                      workerApprovals={controller.nativeChatWorkerApprovals}
                      onRespondPermission={controller.handleNativeChatRespondPermission}
                      composerTray={composerTray}
                      onOpenFile={openFile}
                      hasMore={session.hasMore}
                      olderPages={session.olderPages}
                      onLoadEarlier={session.loadEarlier}
                      onSend={images.sendNativeChat}
                      sendSurfaceId={sendSurfaceId}
                      sessionId={sessionId}
                      pickedTargetSelection={controller.nativeChatPickedTargetSelection}
                      getSendCompletionGeneration={getSendCompletionGeneration}
                      getComposerEditGeneration={controller.getChatComposerEditGeneration}
                      pending={controller.chatPending}
                      onWithdrawPending={controller.withdrawChatSend}
                      imagePreviewsByMessageId={controller.chatImagePreviewsByMessageId}
                      composerScopeKey={controller.chatComposerScopeKey}
                      draftKey={controller.chatDraftKey}
                      onComposerTextChange={controller.setChatComposerText}
                      onAttachImage={
                        controller.nativeChatAcceptsImages
                          ? () => void images.attachImage('library')
                          : undefined
                      }
                      onPasteImages={
                        controller.nativeChatAcceptsImages
                          ? (paste) => void images.attachImage(paste)
                          : undefined
                      }
                      attachments={images.attachments}
                      onRemoveAttachment={images.removeAttachment}
                      isAttaching={images.isAttaching}
                      onMicPress={onMicPress}
                      micActive={micActive}
                      micStarting={micStarting}
                      micProcessing={micProcessing}
                      dictationMode={dictationMode}
                      onMicPressIn={onMicPressIn}
                      onMicPressOut={onMicPressOut}
                      inputLockReason={inputLockReason}
                      hostOutage={hostOutage}
                      agentNotice={agentNotice}
                      agentExited={controller.nativeChatAgentPresence?.presence.exit != null}
                      agentInstall={agentInstall}
                      startFailure={startFailure}
                      sendErrorMessage={
                        continueFailed
                          ? t(
                              'chat.interruptedContinue.failed',
                              "Couldn't continue this chat. Try again, or send a message."
                            )
                          : sendErrorMessage
                      }
                      onDismissSendError={continueFailed ? continuation?.dismissFailure : undefined}
                      onClearSendError={onClearSendError}
                      failedSend={failedSend}
                      {...mentionFiles}
                      skillDiscovery={controller.nativeChatSkills}
                      onNeedSkills={controller.loadNativeChatSkills}
                      sessionOptions={controller.nativeChatSessionOptions}
                      contextUsage={controller.nativeChatContextUsage}
                      promptSuggestion={controller.nativeChatPromptSuggestion}
                      structuredComposer={structuredComposer}
                      keyboardInset={keyboardInset}
                    />
                  </MobileNativeChatNoticeContext.Provider>
                </MobileNativeChatReplyRevealsContext.Provider>
              </MobileNativeChatRootItemSourceContext.Provider>
            </MobileNativeChatVisualContext.Provider>
          </View>
        </MobileQueuedMessageComposerContext.Provider>
      </MobileMarkdownLinksContext.Provider>
    </MobileNativeChatRowOverlaysHost>
  )
  return (
    <MobileMarkdownSlackPeopleContext.Provider value={slackPeople}>
      <MobileNativeChatInvocationsContext.Provider value={invocations}>
        <MobileNativeChatLiveSheetProvider>
          <MobileNativeChatLaunchedTasksProvider rows={messages}>
            <MobileNativeChatReplySheetsProvider>{chat}</MobileNativeChatReplySheetsProvider>
          </MobileNativeChatLaunchedTasksProvider>
        </MobileNativeChatLiveSheetProvider>
      </MobileNativeChatInvocationsContext.Provider>
      {accounts.sheets}
    </MobileMarkdownSlackPeopleContext.Provider>
  )
}

const styles = StyleSheet.create({
  overlay: StyleSheet.absoluteFill
})
