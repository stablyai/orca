import { useWithEndedChatShares } from '@/components/bots/chat-tree/use-ended-chat-share-notices'
import { MovedChatPicturesContext, useMovedChatPictures } from './move/moved-chat-pictures'
import { useNativeChatMoveNote, useNativeChatMovedPlace } from './move/use-native-chat-moved-place'
import { useBotMoveNotice } from '../bots/move/use-bot-move-notice'
import { QueuedMessagesBlockedReason } from './queue/NativeChatQueuedMessageRowTools'
import { useContext } from 'react'
import { useNativeChatStructuredSessionController } from './use-native-chat-structured-session-controller'
import { useBotLinkPrompt } from '@/lib/agent-session/open/bot-link-item-target'
import { NativeChatPairedServerAskStack } from './paired-server-asks/NativeChatPairedServerAskStack'
import { NativeChatUsageLimitActionsProvider } from './usage/NativeChatUsageLimitActions'
import { NativeChatStructuredDockFooter } from './pane/dock/NativeChatStructuredDockFooter'
import { NativeChatOrcaStopContext } from './messages/notices/native-chat-orca-stop-context'
import { useNativeChatHandOff } from './pane/actions/use-native-chat-hand-off'
import { useNativeChatStructuredPaneNotices } from '@/components/native-chat/messages/notices/use-native-chat-structured-pane-notices'
import { useNativeChatSessionSwapState } from './pane/ownership/use-native-chat-session-swap-state'
import { useStructuredChatLiveSession } from './session/structured/use-structured-chat-live-session'
import { NativeChatStructuredPromptCard } from './prompts/NativeChatStructuredPromptCard'
import { NativeChatHistoryPlaceholder } from './host-access/NativeChatHistoryPlaceholder'
import { NativeChatStreamedTranscripts } from './subagents/NativeChatStreamedTranscripts'
import { NativeChatSubagentSheetLayer } from './subagents/NativeChatSubagentSheetLayer'
import { useStructuredNativeChatSubagents } from './subagents/use-structured-native-chat-subagents'
import { NativeChatContextClearFade } from './conversation/projection/NativeChatContextClearFade'
import { useStructuredNativeChatSubmitReveal as useSubmitReveal } from './pane/actions/use-structured-native-chat-submit-reveal'
import { useStructuredPromptResponseHold } from './prompts/use-structured-prompt-response-hold'
import { nativeChatStructuredAsyncQuestion } from './prompts/NativeChatStructuredAsyncQuestion'
import {
  isPreWorkEmptyStructuredChat,
  selectNativeChatViewState,
  structuredChatHistoryPhase
} from './session/status/native-chat-view-state'
import { NativeChatMarkdownImageOwnerContext } from './media/images/native-chat-markdown-image-owner'
import { useRecheckNativeChatFileLinksWhenTurnEnds } from './links/actions/use-native-chat-file-link-existence'
import { useBotChatOwner } from '../bots/chats/use-bot-chat-identity'
import {
  NativeChatSlackMirrorContext,
  useNativeChatSlackMirror
} from './slack-mirror/native-chat-slack-mirror'
import { useStructuredNativeChatPaneCommands } from './pane/actions/use-structured-native-chat-pane-commands'
import { useNativeChatSurface } from './use-native-chat-surface'
import { NativeChatHostFindContext } from './viewport/find/native-chat-host-find'
import { useStructuredNativeChatHostFind } from './viewport/find/use-structured-native-chat-host-find'
import { NativeChatSurface, NativeChatSurfaceFindBar } from './NativeChatSurface'
import type { NativeChatStructuredViewProps } from './native-chat-view-types'
import { useNativeChatInterruptedContinuation } from './usage/NativeChatInterruptedContinue'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import {
  useNativeChatComposerImeHold,
  useNativeChatHeldComposerHandoff
} from '@/store/native-chat/mounted-composers/native-chat-composer-ime-hold'
import { NativeChatPromptSlotNotices } from './composer/controls/NativeChatComposerNotices'
import { NativeChatAntigravityAuthProvider } from './antigravity-auth/native-chat-antigravity-auth'
import { useNativeChatInstallSlot } from './host-access/NativeChatInstallSlot'
import { useNativeChatComposerError } from './composer/controls/use-native-chat-composer-notice'
import { useNativeChatProvisionalLaunch } from './host-access/use-native-chat-provisional-launch'
import { NativeChatRowActionsProvider } from './messages/actions/NativeChatRowActionsProvider'
import { cancelStructuredPrompt } from './session/structured/writes/native-chat-structured-stop-controls'
import { useNativeChatBotHome } from './NativeChatBotHomeScope'
import { useNativeChatPaneFork } from '@/components/native-chat/messages/actions/use-native-chat-fork'
import { useVisibleChatHostAgents } from '@/runtime/native-chat/agent-catalogs/host-structured-agents-sync'
import { useNativeChatStartingActivity } from './session/status/use-native-chat-starting-activity'
import { NativeChatRewindDialogHost } from '@/components/native-chat/messages/actions/NativeChatRewindDialog'
import { NativeChatDockTranscript } from './pane/dock/NativeChatDock'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useNativeChatStructuredComposerTransport } from '@/components/native-chat/composer/submit/use-native-chat-structured-composer-transport'
import { BotChatSwitchScopeContext, useBotChatHarnessSwitch } from '../bots/chats/bot-chat-switch'
import { NativeChatStructuredComposerTrayStack } from '@/components/native-chat/pane/actions/NativeChatStructuredComposerTabStrips'
import { nativeChatPaneHeader } from '@/components/native-chat/pane/actions/NativeChatPaneHeader'
import { NativeChatWorkerAutoCloseBanner } from '@/components/native-chat/worker-lifetime/NativeChatWorkerAutoCloseBanner'
import { structuredAgentSessionReadFailureNotice } from '@/components/native-chat/messages/notices/structured-agent-session-read-failure-notice'
import { useStructuredAgentSessionDeliveryNotices } from '@/components/native-chat/session/structured/delivery/use-structured-agent-session-delivery-notices'
import { dispatchWasWithdrawn } from '../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { useNativeChatHostOutage } from '@/components/native-chat/host-access/use-native-chat-host-outage'
import {
  useNativeChatHostOutageNotice,
  useSharedBotOwnerLeavingNotice
} from '@/components/native-chat/host-access/use-native-chat-host-outage-notice'
import { usePausedBotSendHold } from '@/components/native-chat/host-access/use-paused-bot-send-hold'
import { useNativeChatHostSendGate } from '@/components/native-chat/host-access/use-native-chat-host-send-gate'
import { useStructuredAgentSessionStartFailureFacts } from '@/components/native-chat/messages/notices/use-structured-agent-session-start-failure-facts'
import { pendingPromptsAllUnanswerableHere } from '../../../../shared/agent-session/requests/prompts/agent-session-approval-subject'
import { NativeChatHostSetupContext } from '@/components/native-chat/host-access/native-chat-host-setup'
import {
  NativeChatWorkerChipHost,
  NativeChatWorkerChipSlot
} from './tools/tasks/dock/worker-chip-slot'
import {
  NativeChatWorkerApprovalTimeline,
  nativeChatWorkerApprovalParty
} from './worker-approvals/NativeChatWorkerApprovals'

export function NativeChatStructuredSession(props: Omit<NativeChatStructuredViewProps, 'mode'>) {
  const { ownerWorktreeId, turnBot, bot: chatBot } = useBotChatOwner(props)
  const slackMirror = useNativeChatSlackMirror(chatBot, props.sessionId, props.isVisible)
  const imageOwner = useContext(NativeChatMarkdownImageOwnerContext)
  const fileLinkContext = imageOwner?.fileLinkContext ?? null
  const imageRuntimeContext = imageOwner?.runtimeContext ?? null
  const provisionalLaunch = useNativeChatProvisionalLaunch(ownerWorktreeId, props.sessionId)
  const {
    hostExecution,
    activeAgent,
    providerSwitchFence,
    paneKey,
    composerRef,
    questionAnswerInputRef,
    focusComposer,
    controller
  } = useNativeChatStructuredSessionController(props, provisionalLaunch)
  const { stagedTargetSelection: staged } = hostExecution
  const switchesAgent = staged ? staged.agent !== activeAgent : undefined
  const activeProps = activeAgent === props.agent ? props : { ...props, agent: activeAgent }
  useRecheckNativeChatFileLinksWhenTurnEnds(controller.isWorking)
  const { optionPickerRequest, setOptionPickerRequest, transcriptResetCount } =
    useNativeChatSessionSwapState(props.sessionId, controller.epoch, controller.contextClear.clears)
  const historyPhase = structuredChatHistoryPhase(provisionalLaunch, controller)
  const hostOutage = useNativeChatHostOutage(props.target)
  const ownerLeavingNotice = useSharedBotOwnerLeavingNotice(props.target)
  const hostNotice = useNativeChatHostOutageNotice(hostOutage) ?? ownerLeavingNotice
  const { composerError, reportComposerError } = useNativeChatComposerError(
    controller.commandRefusalCauses,
    props.sessionId,
    hostNotice?.text
  )
  const session = useStructuredChatLiveSession(
    controller,
    historyPhase,
    props.sessionId,
    activeAgent,
    hostOutage === null
  )
  const agentsVersion = useHostStructuredAgentsVersion()
  const executionHostId = getRuntimeTargetHostId(props.target)
  const moveNote = useNativeChatMoveNote(props.sessionId, props.target)
  const movedPlace = useNativeChatMovedPlace(props, ownerWorktreeId, moveNote)
  const movedPictures = useMovedChatPictures(!!moveNote?.movedFrom, controller.journalItems)
  const agentLabel = recomputeOn([agentsVersion], () =>
    structuredAgentLabel(activeAgent, executionHostId)
  )
  const startingActivity = useNativeChatStartingActivity(
    hostExecution.startingMcpServers,
    agentLabel
  )
  const home = ownerWorktreeId ? { worktreeId: ownerWorktreeId, target: props.target } : null
  const botMove = useBotMoveNotice(home)
  const pausedReason = usePausedBotSendHold(home, props.sessionId)
  const hostSendGate = useNativeChatHostSendGate(
    props.target,
    activeAgent,
    hostOutage,
    pausedReason
  )
  const hostHeld = hostSendGate.sendBlockedReason !== null
  const submits = useSubmitReveal(
    controller,
    provisionalLaunch.retry,
    hostHeld,
    focusComposer,
    switchesAgent
  )
  const { steerHead, editNewest } = submits.queuedMessages
  const promptResponse = useStructuredPromptResponseHold(submits.respond)
  const needsFailureFacts =
    submits.queuedMessages.cards.some((card) => card.state === 'returned') ||
    controller.submissions.some(
      (submission) => submission.dispatchState === 'rejected' && !dispatchWasWithdrawn(submission)
    )
  const pairedAsks = { bot: chatBot, sessionId: props.sessionId, session: controller }
  const startFailures = useStructuredAgentSessionStartFailureFacts(
    controller.journalItems,
    needsFailureFacts || activeAgent === 'claude' || activeAgent === 'antigravity',
    controller.submissions
  )
  const deliveryNotices = useStructuredAgentSessionDeliveryNotices({
    ...controller,
    startFailures,
    agentName: agentLabel,
    executionHostId
  })
  // A lost contact is the host notice's to say; the read adds only a refusal the host sent.
  const readFailure =
    controller.status === 'error' && !(hostOutage && !controller.readRefusal)
      ? structuredAgentSessionReadFailureNotice(controller.readRefusal)
      : null
  // Final read refusal replaces the pane because no existing action can succeed.
  const viewState = selectNativeChatViewState(session, { readRetries: readFailure?.final !== true })
  const handOff = useNativeChatHandOff({
    pane: activeProps,
    directory: fileLinkContext,
    readMessages: controller.readMessages,
    epoch: controller.epoch,
    focusComposer
  })
  const paneCommands = useStructuredNativeChatPaneCommands({
    pane: activeProps,
    sessionContext: controller,
    handOff,
    ownerWorktreeId,
    composerRef,
    rewind: controller.rewind.surface
  })
  const prompt = useBotLinkPrompt(props.sessionId, controller.prompts)
  // Unknown prompts leave the composer usable; a send starts a turn whose cancel can resolve them.
  const promptsUnanswerable = pendingPromptsAllUnanswerableHere(controller.prompts)
  const subagents = useStructuredNativeChatSubagents({ ...activeProps, paneKey, controller })
  const answerable = prompt !== null && !promptsUnanswerable
  const draftScopeKey = structuredAgentSessionDraftScopeKey(props.sessionId)
  const imeHoldsComposer = useNativeChatComposerImeHold(draftScopeKey, answerable)
  const composerShown = (!answerable || imeHoldsComposer) && readFailure?.final !== true
  // An owned prompt keeps its card; otherwise a missing program leaves the composer disabled.
  const sessionActive = hostExecution.phase === 'ready' || controller.turnId !== null
  const installLayout = viewState.kind === 'empty' ? 'hero' : 'strip'
  const hidePreWorkSwitchUi = isPreWorkEmptyStructuredChat(historyPhase, viewState, controller)
  const { harnessSwitch: agentSwitch, switchScope } = useBotChatHarnessSwitch(ownerWorktreeId, {
    sessionId: props.sessionId,
    target: props.target,
    activeAgent,
    fence: controller.fence,
    providerSwitchFence,
    stagedTargetSelection: hostExecution.stagedTargetSelection,
    worktreeId: ownerWorktreeId ?? undefined,
    transportEnabled: provisionalLaunch.transportEnabled,
    queuedCards: submits.queuedMessages.cards,
    hidePendingSwitchNotice: hidePreWorkSwitchUi
  })
  // Somebody else's chat keeps its agent: without a switch the pill only shows it.
  const harnessSwitch = controller.rewind.memberReason ? null : agentSwitch
  const install = useNativeChatInstallSlot(
    {
      ...activeProps,
      worktreeId: ownerWorktreeId,
      startFoundNone:
        controller.unavailable?.reason === 'cliMissing' ||
        startFailures.some((fact) => fact.kind === 'cliMissing')
    },
    installLayout,
    sessionActive,
    harnessSwitch
  )
  const surface = useNativeChatSurface({
    tabId: props.tabId,
    sessionId: props.sessionId,
    isVisible: props.isVisible,
    isFocusedGroup: props.isFocusedGroup,
    composerRef,
    questionAnswerInputRef,
    transcriptRef: submits.messageListRef,
    fileLinkContext: imageOwner?.wslMovedFileLinkContext ?? fileLinkContext,
    // A held box is not ready, so it claims focus once the card above it is answered.
    composerReady: composerShown && !imeHoldsComposer && install.unavailableHint === undefined,
    surfaceReady: !composerShown || imeHoldsComposer || install.unavailableHint !== undefined,
    conversationShown: viewState.kind === 'ready',
    ...paneCommands
  })
  useNativeChatHeldComposerHandoff(surface.rootRef, draftScopeKey, imeHoldsComposer)
  const hostFind = useStructuredNativeChatHostFind(
    props.target,
    props.sessionId,
    controller,
    surface.find
  )
  useVisibleChatHostAgents(props.target, props.isVisible, props.sessionId)
  const forks = useNativeChatPaneFork(activeProps, controller, ownerWorktreeId)
  const transport = useNativeChatStructuredComposerTransport({
    props: activeProps,
    controller,
    forks,
    sendThroughLaunch: provisionalLaunch.sendThroughLaunch,
    starting: provisionalLaunch.starting,
    transportEnabled: provisionalLaunch.transportEnabled,
    worktreeId: ownerWorktreeId ?? undefined,
    optionPickerRequest,
    setOptionPickerRequest,
    harnessSwitch,
    onError: reportComposerError,
    reveal: submits,
    sendBlockedReason:
      movedPlace?.sendBlockedReason ?? hostSendGate.sendBlockedReason ?? install.sendBlockedReason
  })
  const continuation = useNativeChatInterruptedContinuation({
    ...controller,
    target: props.target,
    agent: activeAgent,
    sessionId: props.sessionId,
    // A chat on its way to another computer is not continued here.
    isWorking: controller.sendsWait || hostHeld || movedPlace !== null,
    reportComposerError,
    focusComposer,
    transport
  })

  const bot = useNativeChatBotHome(session, controller, transport, home, hostExecution)

  const { setup, notices: paneNotices } = useNativeChatStructuredPaneNotices({
    props: activeProps,
    ownerWorktreeId,
    provisionalLaunch,
    submits,
    startFailures,
    controller,
    continuation,
    deliveryNotices,
    agentLabel,
    viewState,
    readFailure,
    composerError,
    install,
    sessionActive,
    hostPhase: hostExecution.phase,
    hostSendGate,
    hostNotice,
    kickoffSignIn: bot.signInOwed,
    fork: forks.fork
  })
  const notices = useWithEndedChatShares(
    botMove ? [botMove, ...paneNotices] : (movedPlace?.notices ?? paneNotices),
    home,
    props.sessionId
  )
  const usageProviderProps = {
    recovery: controller,
    pane: activeProps,
    directory: fileLinkContext,
    view: continuation.view,
    dock: {
      shown: !readFailure?.final,
      composerShown,
      answerablePrompt: answerable,
      rootRef: surface.rootRef,
      questionAnswerInputRef,
      focusComposer
    }
  }
  return (
    <NativeChatAntigravityAuthProvider target={install.antigravityAuth}>
      <NativeChatSlackMirrorContext.Provider value={slackMirror}>
        <QueuedMessagesBlockedReason.Provider value={controller.rewind.memberReason}>
          <NativeChatSurface
            surface={surface}
            findFoldMode={hostFind.foldSearchVariants}
            working={controller.isWorking}
            className="relative"
          >
            <NativeChatSubagentSheetLayer {...subagents.layer}>
              {nativeChatPaneHeader(
                activeProps,
                ownerWorktreeId,
                surface.appearance.colorScheme,
                handOff
              )}
              <NativeChatWorkerAutoCloseBanner pane={activeProps} />
              <MovedChatPicturesContext value={movedPictures}>
                <NativeChatDockTranscript>
                  <NativeChatWorkerChipHost chip={subagents.chip}>
                    <NativeChatContextClearFade
                      clearing={controller.contextClear.clearing && viewState.kind !== 'error'}
                      overlay={
                        <NativeChatHostFindContext value={hostFind}>
                          <NativeChatSurfaceFindBar surface={surface} isVisible={props.isVisible} />
                        </NativeChatHostFindContext>
                      }
                    >
                      {viewState.kind !== 'ready' ? (
                        <NativeChatHistoryPlaceholder
                          kind={viewState.kind}
                          readFailure={readFailure}
                          cue={historyPhase !== 'unread'}
                          pane={{ slot: install.slot, agent: install.agent, home }}
                        />
                      ) : (
                        <NativeChatRowActionsProvider
                          pane={activeProps}
                          chat={submits.rows}
                          forks={forks}
                        >
                          <NativeChatOrcaStopContext.Provider value={continuation.view}>
                            <NativeChatHostSetupContext.Provider value={setup}>
                              <BotChatSwitchScopeContext.Provider value={switchScope}>
                                <NativeChatWorkerApprovalTimeline
                                  party={nativeChatWorkerApprovalParty(activeProps)}
                                  target={props.target}
                                >
                                  {(timedRows) => (
                                    <NativeChatStreamedTranscripts
                                      reply={controller.streamedReply}
                                      find={surface.find}
                                      // A rewind or a /clear replaces the conversation; switching chats reuses the list.
                                      key={transcriptResetCount}
                                      paneKey={paneKey}
                                      ref={submits.messageListRef}
                                      session={session}
                                      journalItems={controller.journalItems}
                                      journalSubmissions={controller.submissions}
                                      journalLatestTurn={controller.latestTurn}
                                      journalHostWork={controller.hostWork}
                                      hostClockOffsetMs={controller.hostClockOffsetMs}
                                      subagentRoster={controller.subagentRoster}
                                      askers={controller.askers}
                                      railOutline={controller.railOutline}
                                      isVisible={props.isVisible}
                                      isWorking={controller.isWorking}
                                      queueSendsNext={controller.queueSendsNext}
                                      expandSignal={false}
                                      workingStartedAt={controller.workingStartedAt}
                                      settledTurns={controller.settledTurns}
                                      awaitingInput={prompt === null ? null : 'shown'}
                                      turnActivity={controller.turnActivity ?? startingActivity}
                                      stopping={bot.stopControls.stopping}
                                      structuredAttachments
                                      runtimeContext={imageRuntimeContext}
                                      executionHostId={executionHostId}
                                      deliveryNotices={deliveryNotices}
                                      {...{ turnBot, botHome: bot.kickoff, timedRows, transport }}
                                      workflowAgents={subagents.workflowAgents}
                                      workerChip={<NativeChatWorkerChipSlot />}
                                    />
                                  )}
                                </NativeChatWorkerApprovalTimeline>
                              </BotChatSwitchScopeContext.Provider>
                            </NativeChatHostSetupContext.Provider>
                          </NativeChatOrcaStopContext.Provider>
                        </NativeChatRowActionsProvider>
                      )}
                    </NativeChatContextClearFade>
                  </NativeChatWorkerChipHost>
                </NativeChatDockTranscript>
              </MovedChatPicturesContext>
              <NativeChatUsageLimitActionsProvider {...usageProviderProps}>
                {subagents.dock}
                <NativeChatPairedServerAskStack {...pairedAsks} />
                {composerShown ? null : <NativeChatPromptSlotNotices notices={notices} />}
                {subagents.promptSlot(
                  <NativeChatStructuredPromptCard
                    key={prompt ? `${prompt.itemId}:${prompt.revision}` : undefined}
                    {...{ prompt, promptResponse }}
                    awaitingAuthority={controller.awaitingPromptAuthority}
                    declineReply={{ ...transport, agentLabel }}
                    onCancel={() => cancelStructuredPrompt(controller, props.sessionId, prompt)}
                    shouldFocus={
                      !promptsUnanswerable &&
                      !imeHoldsComposer &&
                      props.isVisible &&
                      props.isFocusedGroup
                    }
                    takesFocusedKeys={imeHoldsComposer}
                    answerInputRef={questionAnswerInputRef}
                    attachTo={{
                      target: props.target,
                      paneKey,
                      tabId: props.tabId,
                      worktreeId: ownerWorktreeId ?? undefined,
                      sessionId: props.sessionId,
                      runtimeEnvironmentId: transport.runtimeEnvironmentId
                    }}
                  />
                )}
                {nativeChatStructuredAsyncQuestion(
                  activeProps,
                  controller,
                  session,
                  transport,
                  submits
                )}
                <NativeChatStructuredComposerTrayStack
                  hideTabStrips={prompt !== null}
                  runtimeContext={imageRuntimeContext}
                  {...{ controller, pane: activeProps, transport, focusComposer }}
                  queue={{
                    controller: submits.queuedMessages,
                    chatWorktreeId: ownerWorktreeId ?? null,
                    agentName: agentLabel,
                    statedFailures: startFailures,
                    steerHeld: bot.stopControls.stopping || hostHeld,
                    botPaused: pausedReason !== null,
                    hideSwitchBadge: hidePreWorkSwitchUi,
                    retrySwitches: switchesAgent,
                    focusComposer,
                    editAttachTo: { terminalTabId: props.tabId, agent: activeAgent, transport }
                  }}
                />
                <NativeChatStructuredDockFooter
                  pane={activeProps}
                  paneKey={paneKey}
                  composerRef={composerRef}
                  composerShown={composerShown}
                  install={install}
                  setupFailedInCard={viewState.kind === 'ready' && bot.setupFailed}
                  composerStopControls={bot.stopControls.composer}
                  steerHead={bot.stopControls.stopping ? undefined : steerHead}
                  editNewestQueued={controller.rewind.memberReason ? undefined : editNewest}
                  transport={transport}
                  notices={notices}
                  messages={session.messages}
                />
              </NativeChatUsageLimitActionsProvider>
            </NativeChatSubagentSheetLayer>
            {handOff.dialog}
            <NativeChatRewindDialogHost controller={controller.rewind.dialogController} />
          </NativeChatSurface>
        </QueuedMessagesBlockedReason.Provider>
      </NativeChatSlackMirrorContext.Provider>
    </NativeChatAntigravityAuthProvider>
  )
}
