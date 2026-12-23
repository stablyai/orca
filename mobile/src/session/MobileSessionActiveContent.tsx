import { MobileSessionBotIdentity } from './native-chat/MobileSessionBotIdentity'
import { MobileVoiceCallMicContext } from './native-chat/voice-call/mobile-voice-call-context'
import { MobileBotCardHostProvider } from './native-chat/transcript/bot-cards/MobileBotCardHostProvider'
import { nativeChatTerminalRunner } from './native-chat/native-chat-terminal-runner'
import { useCallback, useMemo, useState } from 'react'
import { computeActiveTerminalKeyboardLift } from '../terminal/keyboard/terminal-keyboard-avoidance-lift'
import {
  terminalPaneDirection,
  terminalPaneKeyboardLayout
} from '../terminal/session/pane-layout/mobile-terminal-pane-layout'
import { Platform, Text, useWindowDimensions, View } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import { MobileBrowserTabBody } from '../browser/MobileBrowserTabBody'
import { TerminalPaneView } from '../terminal/session/pane-layout/TerminalPaneView'
import { MountedTerminalPanes } from '../terminal/session/pane-layout/mounted-terminal-lru'
import { MobileNativeChatOverlay } from './native-chat/MobileNativeChatOverlayVisibility'
import { useMobileSessionNativeChatHostOutage } from './native-chat/status/mobile-native-chat-host-outage'
import { MobileAgentMessageProvider } from './native-chat/transcript/agent-messages/MobileAgentMessageProvider'
import { MobileNativeChatForkProvider } from './MobileNativeChatForkProvider'
import { useMobileAgentMessageNavigation } from './use-mobile-agent-message-navigation'
import { MobileNativeChatDictationPreviewContext } from './native-chat/composer/dictation/mobile-native-chat-dictation-preview-context'
import { resolveMobileNativeChatSessionId } from './native-chat/conversation/mobile-native-chat-eligibility'
import { useThemedStyles } from '../theme/themed-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { stylesSheet } from './mobile-session-styles'
import { TransientToast } from '../components/feedback/TransientToast'
import type { MobileSessionController } from './use-mobile-session-controller'
import { useMobileSessionContentKeyboardLift } from '../terminal/session/input-controls/use-mobile-session-keyboard-lift'
import { useOpenUrlInOrca } from '../browser/tab-navigation/use-open-url-in-orca'
import { useMobileTerminalLinkOpen } from '../terminal/session/links/use-mobile-terminal-link-open'
import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useOpenHostAccounts } from '../accounts/use-open-mobile-accounts'
import { useChatAccountSignIn } from '../accounts/sign-in/use-chat-account-sign-in'
import { useHostProfile } from '../host-catalog/use-host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { FileReader } from '../files/session-documents/MobileSessionFileReader'
import { MobileSessionContentState } from './MobileSessionContentState'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { MobileSessionMarkdownPane } from '../files/session-documents/MobileSessionMarkdownReader'
import { workspaceDraftRowKey } from '../drafts/durable-draft-rows'

export function MobileSessionActiveContent(props: {
  controller: MobileSessionController
  onTerminalHeightChange: (height: number) => void
}) {
  const { controller, onTerminalHeightChange } = props
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const executionHost = useWorkspaceExecutionHost()
  const [paneFrame, setPaneFrame] = useState({ width: 0, height: 0 })
  const paneDirection = terminalPaneDirection(
    paneFrame,
    controller.terminalSplitLayout,
    useWindowDimensions().width
  )
  const {
    hostId,
    worktreeId,
    client,
    terminals,
    terminalTextScale,
    commitPinchedTextScale,
    terminalFontStyle,
    activeHandle,
    terminalSplitActive,
    visibleTerminalHandles,
    notifyTerminalPaneFrame,
    diffComments,
    diffCommentBusy,
    noteAnnouncement,
    createError,
    dictationMode,
    dictationEnabled,
    toast: toastContent,
    handleTerminalInteraction,
    handleTerminalTap,
    browserScreencastSupported,
    openingLinkPageId: openingPage,
    showToast,
    nativeChatSendError,
    nativeChatOverlayInputLockReason,
    nativeChatController,
    dictation,
    chatDictationPreview,
    handleDictationToggle,
    handleDictationPressIn,
    handleDictationPressOut,
    addDiffCommentForFile,
    deleteDiffCommentForFile,
    copyDiffCommentsToClipboard,
    sendDiffCommentsToAgent,
    sendingDiffCommentIds,
    setTerminalWebViewRef,
    releaseTerminalDocument,
    handleTerminalWebReady,
    notifyTerminalFrame,
    notifyTerminalCellBoxChange,
    handleFileTap,
    handleNativeChatFileTap,
    handleTerminalInput,
    handleTerminalQueryReply,
    handleSelectionMode,
    handleSelectionCopy,
    handleSelectionEvicted,
    handleClipboardWrite,
    handleModesChanged,
    handleKeyboardAvoidanceMetrics,
    handleHaptic,
    nativeChatImages,
    nativeChatStructuredComposer,
    activeMarkdownTab,
    activeFileTab,
    activeBrowserTab,
    activePendingTerminalTab,
    isPendingTerminalRecoveryParked,
    retryPendingTerminalRecovery,
    showLoadingState,
    showEmptyState
  } = controller
  const { keyboardLift, activeTerminalKeyboardLift } =
    useMobileSessionContentKeyboardLift(controller)
  const openUrlInOrca = useOpenUrlInOrca(controller)
  const terminalLinks = useMobileTerminalLinkOpen(controller, openUrlInOrca)
  const hostProfile = useHostProfile(hostId)
  const hostTitle = useHostDisplay(hostProfile).title
  const nativeChatHostOutage = useMobileSessionNativeChatHostOutage(controller, hostTitle, t)
  const nativeChatImageSource = useMemo(
    () => (client ? { client, worktreeId } : undefined),
    [client, worktreeId]
  )
  const openNativeChatAccounts = useOpenHostAccounts(controller.router, hostId)
  // Accounts open on the paired host, so a chat another server runs offers none.
  const chatAccounts = useChatAccountSignIn({
    client,
    onPairedHost: executionHost === undefined,
    hostName: hostTitle,
    onSignedIn: showToast,
    openAccounts: openNativeChatAccounts
  })
  const navigateToSender = useCallback(
    (senderWorktreeId: string, paneKey: string) => {
      const execution = executionHost ? `&executionHost=${encodeURIComponent(executionHost)}` : ''
      controller.router.push(
        `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(senderWorktreeId)}?paneKey=${encodeURIComponent(paneKey)}${execution}&${BRIDGE_OPEN_INTENT_ROUTE_PARAM}=1`
      )
    },
    [controller.router, hostId, executionHost]
  )
  const openSender = useMobileAgentMessageNavigation(
    client,
    navigateToSender,
    JSON.stringify([hostId, executionHost, worktreeId, controller.activeSessionTab?.id]),
    controller.showToast,
    controller
  )
  const { presentedConnState, showOfflineState, forceReconnectHost } = controller
  // Review notes are for working-tree diffs only.
  const fileTabTakesNotes =
    activeFileTab?.diffSource === 'staged' || activeFileTab?.diffSource === 'unstaged'
  const toast = <TransientToast message={toastContent} bottomInset={0} lift={keyboardLift} />
  const content =
    showLoadingState || showEmptyState || showOfflineState ? (
      <MobileSessionContentState
        connState={presentedConnState}
        hostName={hostTitle}
        lastTabs={controller.visibleTabs.length > 0 ? { hostId, worktreeId } : null}
        loading={showLoadingState}
        creating={controller.createTabBusy}
        createError={createError}
        onReconnect={forceReconnectHost ? () => void forceReconnectHost(hostId) : null}
        onRetryTabs={() => void retryPendingTerminalRecovery()}
        onNewTab={controller.handleOpenNewTab}
      />
    ) : activeMarkdownTab ? (
      <View style={styles.markdownFrame}>
        <MobileSessionMarkdownPane
          controller={controller}
          tab={activeMarkdownTab}
          executionHost={executionHost}
          onOpenLink={openUrlInOrca}
          keyboardLift={keyboardLift}
        />
        {toast}
      </View>
    ) : activeFileTab ? (
      <View style={styles.markdownFrame}>
        <FileReader
          documentId={JSON.stringify([hostId, executionHost, worktreeId, activeFileTab.id])}
          client={client}
          worktreeId={worktreeId}
          doc={controller.fileDocs.get(activeFileTab.id)}
          title={activeFileTab.title || t('session.activeContent.fileTitle', 'File')}
          relativePath={activeFileTab.relativePath}
          language={activeFileTab.language}
          noteDraftKey={
            fileTabTakesNotes
              ? workspaceDraftRowKey(
                  'fileNote',
                  { hostId, executionHost, worktreeId },
                  activeFileTab.relativePath
                )
              : undefined
          }
          diffCommentActions={
            fileTabTakesNotes
              ? {
                  comments: diffComments,
                  sendingCommentIds: sendingDiffCommentIds,
                  busy: diffCommentBusy,
                  onAdd: addDiffCommentForFile,
                  onDelete: deleteDiffCommentForFile,
                  onCopyAll: copyDiffCommentsToClipboard,
                  onSendAll: sendDiffCommentsToAgent
                }
              : undefined
          }
        />
        {toast}
      </View>
    ) : activeBrowserTab ? (
      <View style={styles.browserFrame}>
        {/* Why: pane owns imperative frame refs; don't render a stale frame while the old stream effect cleans up. */}
        <MobileBrowserTabBody
          key={activeBrowserTab.browserPageId ?? activeBrowserTab.id}
          // Starting the stream early can exhaust the guest registration timeout before create returns.
          client={openingPage && activeBrowserTab.browserPageId === openingPage ? null : client}
          worktreeId={worktreeId}
          tab={activeBrowserTab}
          screencastSupported={browserScreencastSupported}
          hostSupport={controller.browserHostSupport}
          keyboardLift={keyboardLift}
          bottomInset={controller.insets.bottom}
          onToast={showToast}
        />
        {toast}
      </View>
    ) : activePendingTerminalTab ? (
      isPendingTerminalRecoveryParked ? (
        <MobileStateView
          icon={CircleAlert}
          title={t(
            'session.activeContent.terminalTakingLonger',
            'Terminal is taking longer than expected'
          )}
          action={{
            label: t('common.retry', 'Retry'),
            onPress: () => void retryPendingTerminalRecovery()
          }}
        />
      ) : (
        <MobileStateView
          loading
          title={
            activePendingTerminalTab.title ||
            t('session.activeContent.loadingTerminal', 'Loading terminal')
          }
        />
      )
    ) : (
      <View style={styles.terminalFrame}>
        <MountedTerminalPanes terminals={terminals} visibleHandles={visibleTerminalHandles}>
          {(terminal) => (
            <TerminalPaneView
              key={terminal.handle}
              handle={terminal.handle}
              active={terminal.handle === activeHandle}
              visible={visibleTerminalHandles.includes(terminal.handle)}
              splitIndex={
                terminalSplitActive && visibleTerminalHandles.includes(terminal.handle)
                  ? visibleTerminalHandles.indexOf(terminal.handle)
                  : undefined
              }
              splitDirection={paneDirection}
              splitFrame={paneFrame}
              keyboardInset={keyboardLift}
              title={terminal.title}
              onFrame={notifyTerminalPaneFrame}
              keyboardLift={
                terminal.handle !== activeHandle &&
                !(terminalSplitActive && visibleTerminalHandles.includes(terminal.handle))
                  ? 0
                  : terminalSplitActive
                    ? computeActiveTerminalKeyboardLift({
                        keyboardLift: terminalPaneKeyboardLayout(
                          paneFrame,
                          paneDirection,
                          visibleTerminalHandles.indexOf(terminal.handle),
                          keyboardLift
                        ).occlusion,
                        metrics: controller.terminalKeyboardMetrics.get(terminal.handle),
                        terminalFrameHeight:
                          controller.getTerminalPaneViewport(terminal.handle).terminalFrameRef
                            .current?.height ?? 0
                      })
                    : activeTerminalKeyboardLift
              }
              terminalTheme={terminal.terminalTheme}
              hostSettings={controller.terminalHostSettings}
              textScale={terminalTextScale}
              fontStyle={terminalFontStyle}
              onTextScaleChange={commitPinchedTextScale}
              onRef={setTerminalWebViewRef}
              onDocumentReleased={releaseTerminalDocument}
              onWebReady={handleTerminalWebReady}
              onCellBoxChange={notifyTerminalCellBoxChange}
              onSelectionMode={handleSelectionMode}
              onSelectionCopy={handleSelectionCopy}
              onSelectionEvicted={handleSelectionEvicted}
              onClipboardWrite={handleClipboardWrite}
              onModesChanged={handleModesChanged}
              onKeyboardAvoidanceMetrics={handleKeyboardAvoidanceMetrics}
              onHaptic={handleHaptic}
              onTerminalInput={handleTerminalInput}
              onTerminalQueryReply={handleTerminalQueryReply}
              onTerminalInteraction={handleTerminalInteraction}
              onTerminalTap={handleTerminalTap}
              onFileTap={handleFileTap}
              onOpenUrl={terminalLinks.handleTerminalOpenUrl}
            />
          )}
        </MountedTerminalPanes>
        <MobileNativeChatDictationPreviewContext.Provider value={chatDictationPreview}>
          <MobileAgentMessageProvider
            key={JSON.stringify([hostId, executionHost, worktreeId])}
            {...{ hostId, executionHost, worktreeId, open: openSender }}
            tabs={controller.sessionTabs}
            terminals={controller.terminals}
            scopeKey={nativeChatImageSource}
          >
            <MobileNativeChatForkProvider controller={controller}>
              <MobileBotCardHostProvider {...{ client, hostId, executionHost, hostTitle }}>
                <MobileSessionBotIdentity controller={controller}>
                  <MobileVoiceCallMicContext
                    value={dictationEnabled ? controller.startCallDictation : null}
                  >
                    <MobileNativeChatOverlay
                      controller={nativeChatController}
                      imageSource={nativeChatImageSource}
                      hostId={hostId}
                      executionHost={executionHost}
                      worktreePath={controller.worktreePath}
                      worktreeHostId={controller.worktreeHostId}
                      connState={controller.connState}
                      activeSessionTabId={controller.activeSessionTab?.id}
                      onOpenFile={handleNativeChatFileTap}
                      images={nativeChatImages}
                      structuredComposer={nativeChatStructuredComposer}
                      onMicPress={dictationEnabled ? handleDictationToggle : undefined}
                      micActive={dictation.isStarting || dictation.isRecording}
                      micStarting={dictation.isStarting}
                      micProcessing={dictation.isProcessing}
                      dictationMode={dictationMode}
                      onMicPressIn={handleDictationPressIn}
                      onMicPressOut={handleDictationPressOut}
                      inputLockReason={nativeChatOverlayInputLockReason}
                      sendErrorMessage={nativeChatSendError.message}
                      onClearSendError={nativeChatSendError.clear}
                      sendSurfaceId={controller.nativeChatScopeKey ?? ''}
                      sessionId={resolveMobileNativeChatSessionId(controller.activeSessionTab)}
                      getSendCompletionGeneration={controller.getSendCompletionGeneration}
                      keyboardInset={keyboardLift}
                      // A workspace routed to another server stops with that server, whose name the phone lacks.
                      hostName={executionHost === undefined && hostProfile ? hostTitle : null}
                      onOpenUrlInOrca={openUrlInOrca}
                      linkOpenMode={controller.linkOpenMode}
                      hostOutage={nativeChatHostOutage}
                      onRunInTerminal={nativeChatTerminalRunner(controller)}
                      onOpenAccounts={chatAccounts.openAccounts}
                      accountSignIn={chatAccounts.accountSignIn}
                      onToast={controller.showToast}
                    />
                  </MobileVoiceCallMicContext>
                </MobileSessionBotIdentity>
              </MobileBotCardHostProvider>
            </MobileNativeChatForkProvider>
          </MobileAgentMessageProvider>
        </MobileNativeChatDictationPreviewContext.Provider>
        {terminalLinks.terminalLinkSheet}
        {chatAccounts.sheet}
        {toast}
      </View>
    )
  return (
    <View
      // Why: one frame under every branch; react-native-web observes onLayout only on a View that mounts with it.
      style={styles.contentFrame}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout
        notifyTerminalFrame({ width, height })
        onTerminalHeightChange(Math.floor(height))
        setPaneFrame((previous) =>
          previous.width === width && previous.height === height ? previous : { width, height }
        )
      }}
    >
      {Platform.OS === 'web' ? (
        <View aria-live="polite" pointerEvents="none" style={styles.liveRegion}>
          {noteAnnouncement ? <Text key={noteAnnouncement.id}>{noteAnnouncement.text}</Text> : null}
        </View>
      ) : null}
      {content}
    </View>
  )
}
