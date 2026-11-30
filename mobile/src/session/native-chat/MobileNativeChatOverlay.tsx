import type { ChatAccountSignIn } from '../../accounts/sign-in/use-chat-account-sign-in'
import type { AgentSessionAccountKind } from '../../../../src/shared/agent-session/failures/agent-session-availability'
import { slackPeopleOf } from '../../../../src/shared/connectors/slack-mention-tokens'
import { MobileQueuedMessageComposerContext } from './input/queued-messages/mobile-queued-message-composer-context'
import { MobileMarkdownSlackPeopleContext } from '../../components/markdown/parsing/mobile-markdown-mentions'
import { Activity, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { MobileNativeChatView, type MobileNativeChatInputLockReason } from './MobileNativeChatView'
import { useMobileNativeChatProjection } from './transcript/projection/use-mobile-native-chat-projection'
import { nativeChatDockedTaskList } from '../../../../src/shared/native-chat/input/task-lists/native-chat-task-list-state'
import type { MobileNativeChatImageAttachments } from './composer/attachments/use-mobile-native-chat-image-attachments'
import type { MobileNativeChatController } from './mobile-native-chat-controller-contract'
import { useMobileNativeChatFiles } from './links/use-mobile-native-chat-files'
import type { MobileNativeChatStructuredComposer } from './composer/commands/mobile-native-chat-structured-composer'
import { useMobileNativeChatComposerTray } from './composer/menus/use-mobile-native-chat-composer-tray'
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
import { MobileNativeChatRowOverlaysHost } from './transcript/message-actions/MobileNativeChatRowOverlaysHost'
import type { MobileLinkOpenMode } from '../../storage/preferences'
import { nativeChatAskRequiresTerminal } from '../../../../src/shared/native-chat/native-chat-agent-support'
import { tuiAgentDisplayName } from '../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { MobileNativeChatNoticeContext } from './transcript/notices/mobile-native-chat-notice-context'
import { useMobileAntigravityChatAccountSheet } from './transcript/notices/MobileAntigravityChatAccountSheet'
import type { MobileNativeChatImageSource } from './visual/mobile-native-chat-image-preview'
import type { MobileNativeChatHostOutage } from './status/mobile-native-chat-host-outage'
import { MobileMarkdownLinksContext } from '../../components/markdown/links/mobile-markdown-links-context'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

type Props = {
  controller: MobileNativeChatController
  imageSource?: MobileNativeChatImageSource
  /** The workspace's folder on its host; null until known, which leaves chat paths unchecked. */
  worktreePath: string | null
  connState: ConnectionState
  activeSessionTabId?: string | null
  /** `cwd` is the folder the chat runs in when its host pinned a workspace sub-folder. */
  onOpenFile: (pathText: string, cwd?: string) => void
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
  /** Signs `agent` in on the chat's host as its chat launches it; `command` types it on older hosts. */
  onSignIn?: (
    agent: string,
    account: AgentSessionAccountKind | undefined,
    command: string | null
  ) => void
  hostOutage?: MobileNativeChatHostOutage | null
}

// Hide the last chat behind its terminal instead of unmounting it, so returning keeps its rows and parsed markdown.
export function MobileNativeChatOverlay(props: Props): React.JSX.Element | null {
  const shown = props.controller.showNativeChat
  // While hidden, the live lane is starved to an empty chat; draw the last shown props so the hidden tree does no work.
  const [lastShown, setLastShown] = useState<Props | null>(null)
  if (shown && lastShown !== props) {
    setLastShown(props)
  }
  const drawn = shown ? props : lastShown
  // The same element while hidden lets React skip the hidden tree.
  const content = useMemo(
    () => (drawn ? <MobileNativeChatOverlayContent {...drawn} /> : null),
    [drawn]
  )
  if (!content) {
    return null
  }
  return <Activity mode={shown ? 'visible' : 'hidden'}>{content}</Activity>
}

function MobileNativeChatOverlayContent({
  controller,
  imageSource,
  worktreePath,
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
  sendSurfaceId,
  sessionId,
  getSendCompletionGeneration,
  keyboardInset,
  hostName,
  onOpenUrlInOrca,
  linkOpenMode,
  onRunInTerminal,
  onSignIn,
  hostOutage = null,
  onOpenAccounts,
  accountSignIn,
  onToast
}: Props): React.JSX.Element {
  const session = controller.nativeChatSession
  const agent = controller.nativeChatAgent ?? ''
  const fullContent = useMobileNativeChatMessageDetail(
    session.messages,
    controller.nativeChatItemSource
  )
  const slackPeople = useMemo(() => slackPeopleOf(session.messages), [session.messages])
  const folded = useMobileNativeChatProjection(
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
  const taskList = useMemo(() => nativeChatDockedTaskList(folded), [folded])
  const streaming = controller.nativeChatStreamingText ?? null
  const queued = controller.nativeChatQueued
  const composerTray = useMobileNativeChatComposerTray({
    queued: {
      cards: queued.cards,
      onSend: queued.send,
      onDelete: queued.delete,
      onClearAll: queued.clear,
      clearIds: queued.clearIds,
      onEdit: queued.edit,
      editor: queued.editor,
      onMove: queued.move,
      pause: queued.pause,
      onResume: queued.resume,
      sessionKey: queued.sessionKey,
      // Hold steering while Stop ends the turn; use the session’s single display-status decision.
      steerHeld: controller.nativeChatTurnIndicator?.stopping === true,
      agentWorking: controller.nativeChatTurnActive
    },
    taskList,
    backgroundTasks: controller.nativeChatBackgroundTasks,
    workerDock: controller.nativeChatWorkerDock,
    workerApprovals: controller.nativeChatWorkerApprovals.open
  })
  const visuals = useMobileNativeChatVisualRenderer(controller.nativeChatVisualSource)
  const replyReveals = useMobileNativeChatReplyReveals(folded, streaming !== null, sendSurfaceId)
  const itemSource = controller.nativeChatItemSource
  const detailSource = useMobileNativeChatDetailSource(itemSource, fullContent.detail)
  const { mentionFiles, markdownLinks, openFile } = useMobileNativeChatFiles({
    controller,
    worktreePath,
    imageSource,
    connState,
    onOpenFile
  })
  const queuedComposerContext = useMemo(
    () => ({
      agent,
      structured: structuredComposer ?? null,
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
  const signInRef = useRef(onSignIn)
  useLayoutEffect(() => {
    signInRef.current = onSignIn
  }, [onSignIn])
  const signIn = useCallback(
    (account: AgentSessionAccountKind | undefined, command: string | null) =>
      signInRef.current?.(agent, account, command),
    [agent]
  )
  const t = useMobileTranslation()
  const continuation = controller.nativeChatInterruptedContinue
  const agySheet = useMobileAntigravityChatAccountSheet(
    controller.nativeChatUsageLimit?.antigravityAccounts,
    onToast
  )
  const noticeView = useMemo(
    () => ({
      hostName,
      ...(agent ? { agentName: tuiAgentDisplayName(agent) ?? agent } : {}),
      onRunInTerminal: runInTerminal,
      ...(onSignIn && agent ? { onSignIn: signIn } : {}),
      usageLimit: controller.nativeChatUsageLimit,
      unresolvedFailureRows: controller.nativeChatUnresolvedFailureRows,
      ...(onOpenAccounts ? { openAccounts: onOpenAccounts } : {}),
      ...(accountSignIn ? { accountSignIn } : {}),
      ...(agySheet.open ? { openAntigravityAccounts: agySheet.open } : {}),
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
      continuation,
      onClearSendError,
      runInTerminal,
      onSignIn,
      signIn,
      controller.nativeChatUsageLimit,
      controller.nativeChatUnresolvedFailureRows,
      onOpenAccounts,
      accountSignIn,
      agySheet.open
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
                      messages={session.messages}
                      folded={folded}
                      status={session.status}
                      error={session.error}
                      readFailedFinally={session.readFailedFinally === true}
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
                      turnJournal={controller.nativeChatTurnJournal}
                      transcriptLoading={session.transcriptLoading}
                      receipts={controller.nativeChatReceipts}
                      actionablePromptIds={controller.nativeChatActionablePromptIds}
                      streaming={streaming}
                      onStop={controller.handleNativeChatStop}
                      ask={controller.nativeChatAsk}
                      askPending={controller.nativeChatAskPending}
                      askSendSource={controller.nativeChatAskSendSource}
                      askKey={controller.nativeChatAskKey}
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
                      permission={controller.nativeChatPermission}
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
                      getSendCompletionGeneration={getSendCompletionGeneration}
                      getComposerEditGeneration={controller.getChatComposerEditGeneration}
                      pending={controller.chatPending}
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
                      {...mentionFiles}
                      skillDiscovery={controller.nativeChatSkills}
                      onNeedSkills={controller.loadNativeChatSkills}
                      sessionOptions={controller.nativeChatSessionOptions}
                      contextUsage={controller.nativeChatContextUsage}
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
      {chat}
      {agySheet.sheet}
    </MobileMarkdownSlackPeopleContext.Provider>
  )
}

const styles = StyleSheet.create({
  overlay: StyleSheet.absoluteFill
})
