import { MobileSessionBotIdentity } from './native-chat/MobileSessionBotIdentity'
import { MobileBotCardHostProvider } from './native-chat/transcript/bot-cards/MobileBotCardHostProvider'
import { nativeChatTerminalRunner } from './native-chat/native-chat-terminal-runner'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
import type { MobileSessionActiveContentController } from './mobile-session-active-content-controller'

export function MobileSessionActiveContent(props: {
  controller: MobileSessionActiveContentController
  onTerminalHeightChange: (height: number) => void
}) {
  const { controller, onTerminalHeightChange } = props
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const executionHost = useWorkspaceExecutionHost()
  const [paneFrame, setPaneFrame] = useState({ width: 0, height: 0 })
  const paneDirection = terminalPaneDirection(
    paneFrame,
    controller.terminalPreferences.terminalSplitLayout,
    useWindowDimensions().width
  )
  const { hostId, worktreeId } = controller.route
  const { client } = controller.connection
  const { terminals } = controller.terminalState
  const { terminalTextScale, terminalFontStyle } = controller.terminalPreferences
  const { commitPinchedTextScale } = controller.preferenceFocus
  const { activeHandle } = controller.tabState
  const {
    terminalSplitActive,
    notifyTerminalPaneFrame,
    handleTerminalInteraction,
    handleTerminalTap,
    setTerminalWebViewRef,
    handleTerminalWebReady,
    notifyTerminalFrame
  } = controller.terminalWebview
  const { visibleTerminalHandles } = controller.visiblePanes
  const { diffComments, diffCommentBusy } = controller.diffNotes
  const {
    noteAnnouncement,
    addDiffCommentForFile,
    deleteDiffCommentForFile,
    copyDiffCommentsToClipboard,
    sendDiffCommentsToAgent,
    sendingDiffCommentIds
  } = controller.diffNoteActions
  const { createError, openingLinkPageId: openingPage } = controller.creation
  const { dictationMode, dictationEnabled } = controller.dictationSettings
  const { toast: toastContent } = controller.toastState
  const { browserScreencastSupported } = controller.hostFeatures
  const { showToast } = controller.feedback
  const { nativeChatSendError, nativeChatOverlayInputLockReason, nativeChatController } =
    controller.nativeChat
  const {
    dictation,
    chatDictationPreview,
    handleDictationToggle,
    handleDictationPressIn,
    handleDictationPressOut
  } = controller.dictationControls
  const { releaseTerminalDocument } = controller.subscriptions
  const { notifyTerminalCellBoxChange } = controller.keyboardState
  const { handleFileTap, handleNativeChatFileTap } = controller.fileActions
  const { handleTerminalInput, handleTerminalQueryReply } = controller.terminalInput
  const {
    handleSelectionMode,
    handleSelectionCopy,
    handleSelectionEvicted,
    handleClipboardWrite,
    handleModesChanged,
    handleKeyboardAvoidanceMetrics,
    handleHaptic
  } = controller.accessorySelection
  const { nativeChatImages, nativeChatStructuredComposer } = controller.attachments
  const {
    activeMarkdownTab,
    activeFileTab,
    activeBrowserTab,
    activePendingTerminalTab,
    isPendingTerminalRecoveryParked
  } = controller.bulkClose
  const { retryPendingTerminalRecovery } = controller.tabReconciliation
  const { showLoadingState, showEmptyState } = controller.presentation
  const { keyboardLift, activeTerminalKeyboardLift } =
    useMobileSessionContentKeyboardLift(controller)
  const openUrlInOrca = useOpenUrlInOrca(controller, true)
  const terminalLinks = useMobileTerminalLinkOpen(controller, openUrlInOrca)
  const hostProfile = useHostProfile(hostId)
  const hostTitle = useHostDisplay(hostProfile).title
  const nativeChatHostOutage = useMobileSessionNativeChatHostOutage(controller, hostTitle, t)
  const nativeChatImageSource = useMemo(
    () => (client ? { client, worktreeId } : undefined),
    [client, worktreeId]
  )
  const openNativeChatAccounts = useOpenHostAccounts(controller.route.router, hostId)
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
      controller.route.router.push(
        `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(senderWorktreeId)}?paneKey=${encodeURIComponent(paneKey)}${execution}&${BRIDGE_OPEN_INTENT_ROUTE_PARAM}=1`
      )
    },
    [controller.route.router, hostId, executionHost]
  )
  const openSender = useMobileAgentMessageNavigation(
    client,
    navigateToSender,
    JSON.stringify([hostId, executionHost, worktreeId, controller.selection.activeSessionTab?.id]),
    controller.feedback.showToast,
    controller
  )
  const { presentedConnState, showOfflineState } = controller.presentation
  const { forceReconnectHost } = controller.connection
  // Done on the browser bar: leave the browser view for the most recently visited other tab; the tab stays open.
  const tabVisitSeqRef = useRef(new Map<string, number>())
  const nextVisitSeqRef = useRef(1)
  useLayoutEffect(() => {
    const id = controller.selection.activeSessionTab?.id
    if (id && !tabVisitSeqRef.current.has(id)) {
      tabVisitSeqRef.current.set(id, nextVisitSeqRef.current++)
    }
  }, [controller.selection.activeSessionTab])
  const dismissTargetTab = useMemo(() => {
    const currentId = controller.selection.activeSessionTab?.id
    const others = controller.tabState.sessionTabs.filter((tab) => tab.id !== currentId)
    if (others.length === 0) {
      return null
    }
    const seq = tabVisitSeqRef.current
    // Visited tabs rank by visit order; unvisited ones fall back to layout order.
    return others
      .map((tab, i) => ({ tab, at: seq.get(tab.id) ?? -(i + 1) }))
      .reduce((a, b) => (b.at > a.at ? b : a)).tab
  }, [controller.selection.activeSessionTab, controller.tabState.sessionTabs])
  const dismissBrowserTab = useCallback(() => {
    if (dismissTargetTab) {
      controller.tabSwitching.switchSessionTab(dismissTargetTab)
    }
  }, [dismissTargetTab, controller.tabSwitching])
  // Review notes are for working-tree diffs only.
  const fileTabTakesNotes =
    activeFileTab?.diffSource === 'staged' || activeFileTab?.diffSource === 'unstaged'
  const toast = <TransientToast message={toastContent} bottomInset={0} lift={keyboardLift} />
  const content =
    showLoadingState || showEmptyState || showOfflineState ? (
      <MobileSessionContentState
        connState={presentedConnState}
        hostName={hostTitle}
        lastTabs={controller.bulkClose.visibleTabs.length > 0 ? { hostId, worktreeId } : null}
        loading={showLoadingState}
        creating={controller.panelRoutes.createTabBusy}
        createError={createError}
        onReconnect={forceReconnectHost ? () => void forceReconnectHost(hostId) : null}
        onRetryTabs={() => void retryPendingTerminalRecovery()}
        onNewTab={controller.panelRoutes.handleOpenNewTab}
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
          doc={controller.documents.fileDocs.get(activeFileTab.id)}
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
          hostSupport={controller.hostFeatures.browserHostSupport}
          keyboardLift={keyboardLift}
          bottomInset={controller.screenLayout.insets.bottom}
          onDismiss={dismissTargetTab ? dismissBrowserTab : undefined}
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
                        metrics: controller.terminalState.terminalKeyboardMetrics.get(
                          terminal.handle
                        ),
                        terminalFrameHeight:
                          controller.panes.getTerminalPaneViewport(terminal.handle).terminalFrameRef
                            .current?.height ?? 0
                      })
                    : activeTerminalKeyboardLift
              }
              terminalTheme={terminal.terminalTheme}
              hostSettings={controller.hostSettings.terminalHostSettings}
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
            tabs={controller.tabState.sessionTabs}
            terminals={controller.terminalState.terminals}
            scopeKey={nativeChatImageSource}
          >
            <MobileNativeChatForkProvider controller={controller}>
              <MobileBotCardHostProvider {...{ client, hostId, executionHost, hostTitle }}>
                <MobileSessionBotIdentity controller={controller}>
                  <MobileNativeChatOverlay
                    controller={nativeChatController}
                    imageSource={nativeChatImageSource}
                    hostId={hostId}
                    executionHost={executionHost}
                    worktreePath={controller.workspace.worktreePath}
                    worktreeHostId={controller.workspace.worktreeHostId}
                    connState={controller.connection.connState}
                    activeSessionTabId={controller.selection.activeSessionTab?.id}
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
                    sendSurfaceId={controller.nativeChat.nativeChatScopeKey ?? ''}
                    sessionId={resolveMobileNativeChatSessionId(
                      controller.selection.activeSessionTab
                    )}
                    getSendCompletionGeneration={controller.nativeChat.getSendCompletionGeneration}
                    keyboardInset={keyboardLift}
                    // A workspace routed to another server stops with that server, whose name the phone lacks.
                    hostName={executionHost === undefined && hostProfile ? hostTitle : null}
                    onOpenUrlInOrca={openUrlInOrca}
                    linkOpenMode={controller.terminalPreferences.linkOpenMode}
                    hostOutage={nativeChatHostOutage}
                    onRunInTerminal={nativeChatTerminalRunner(controller)}
                    onOpenAccounts={chatAccounts.openAccounts}
                    accountSignIn={chatAccounts.accountSignIn}
                    onToast={controller.feedback.showToast}
                  />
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
