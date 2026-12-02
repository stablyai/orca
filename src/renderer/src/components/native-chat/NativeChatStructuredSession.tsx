import { useNativeChatStructuredSessionController } from './use-native-chat-structured-session-controller'
import { useBotLinkPrompt } from '@/lib/agent-session/open/bot-link-item-target'
import { NativeChatUsageLimitActionsProvider } from './usage/NativeChatUsageLimitActions'
import { NativeChatStructuredDockFooter } from './pane/dock/NativeChatStructuredDockFooter'
import { NativeChatOrcaStopContext } from './messages/notices/native-chat-orca-stop-context'
import { useNativeChatHandOff } from './pane/actions/use-native-chat-hand-off'
import { useNativeChatStructuredPaneNotices } from '@/components/native-chat/messages/notices/use-native-chat-structured-pane-notices'
import { useNativeChatSessionSwapState } from './pane/ownership/use-native-chat-session-swap-state'
import { useStructuredChatLiveSession } from './session/structured/use-structured-chat-live-session'
import { NativeChatStructuredPromptCard } from './prompts/NativeChatStructuredPromptCard'
import { NativeChatHistoryPlaceholder } from './host-access/NativeChatHistoryPlaceholder'
import { NativeChatSubagentTranscripts } from './subagents/NativeChatSubagentTranscripts'
import { NativeChatSubagentSheetLayer } from './subagents/NativeChatSubagentSheetLayer'
import { useStructuredNativeChatSubagents } from './subagents/use-structured-native-chat-subagents'
import { NativeChatContextClearFade } from './conversation/projection/NativeChatContextClearFade'
import { useStructuredNativeChatSubmitReveal as useSubmitReveal } from './pane/actions/use-structured-native-chat-submit-reveal'
import { useStructuredPromptResponseHold } from './prompts/use-structured-prompt-response-hold'
import { nativeChatStructuredAsyncQuestion } from './prompts/NativeChatStructuredAsyncQuestion'
import {
  selectNativeChatViewState,
  structuredChatHistoryPhase
} from './session/status/native-chat-view-state'
import { useNativeChatFileLinkContext } from './links/actions/use-native-chat-file-link-context'
import { useRecheckNativeChatFileLinksWhenTurnEnds } from './links/actions/use-native-chat-file-link-existence'
import { useBotChatOwner } from '../bots/use-bot-chat-identity'
import { useGentBotChatSkin } from '../gent-bots/gent-bot-chat-skin'
import {
  NativeChatSlackMirrorContext,
  useNativeChatSlackMirror
} from './slack-mirror/native-chat-slack-mirror'
import { useNativeChatImageRuntimeContext } from './media/images/native-chat-image-runtime-context'
import { useStructuredNativeChatPaneCommands } from './pane/actions/use-structured-native-chat-pane-commands'
import { useNativeChatSurface } from './use-native-chat-surface'
import { NativeChatSurface, NativeChatSurfaceFindBar } from './NativeChatSurface'
import type { NativeChatStructuredViewProps } from './native-chat-view-types'
import { useNativeChatInterruptedContinuation } from './usage/NativeChatInterruptedContinue'
import { NativeChatPromptSlotNotices } from './composer/controls/NativeChatComposerNotices'
import { NativeChatAntigravityAuthProvider } from './antigravity-auth/native-chat-antigravity-auth'
import { useNativeChatInstallSlot } from './host-access/NativeChatInstallSlot'
import { useNativeChatComposerError } from './composer/controls/use-native-chat-composer-notice'
import { useNativeChatProvisionalLaunch } from './host-access/use-native-chat-provisional-launch'
import { NativeChatRowActionsProvider } from './messages/actions/NativeChatRowActionsProvider'
import { NativeChatQueuedMessageList } from './queue/NativeChatQueuedMessageList'
import { cancelStructuredPrompt } from './session/structured/writes/native-chat-structured-stop-controls'
import { useNativeChatBotHome } from './NativeChatBotHomeScope'
import { useNativeChatPaneFork } from '@/components/native-chat/messages/actions/use-native-chat-fork'
import { NativeChatDockTranscript } from './pane/dock/NativeChatDock'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { useNativeChatStructuredComposerTransport } from '@/components/native-chat/composer/submit/use-native-chat-structured-composer-transport'
import { NativeChatStructuredComposerTabStrips } from '@/components/native-chat/pane/actions/NativeChatStructuredComposerTabStrips'
import { nativeChatPaneHeader } from '@/components/native-chat/pane/actions/NativeChatPaneHeader'
import { NativeChatWorkerAutoCloseBanner } from '@/components/native-chat/worker-lifetime/NativeChatWorkerAutoCloseBanner'
import { structuredAgentSessionReadFailureNotice } from '@/components/native-chat/messages/notices/structured-agent-session-read-failure-notice'
import { useStructuredAgentSessionDeliveryNotices } from '@/components/native-chat/session/structured/delivery/use-structured-agent-session-delivery-notices'
import { dispatchWasWithdrawn } from '../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { useNativeChatHostOutage } from '@/components/native-chat/host-access/use-native-chat-host-outage'
import { useNativeChatHostOutageNotice } from '@/components/native-chat/host-access/use-native-chat-host-outage-notice'
import { useBotForWorkspace } from '@/components/bots/bot-workspace'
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
  const gentSkin = useGentBotChatSkin(chatBot)
  const slackMirror = useNativeChatSlackMirror(chatBot, props.sessionId)
  const fileLinkContext = useNativeChatFileLinkContext(props.tabId)
  const provisionalLaunch = useNativeChatProvisionalLaunch(ownerWorktreeId, props.sessionId)
  const { hostExecution, paneKey, composerRef, questionAnswerInputRef, focusComposer, controller } =
    useNativeChatStructuredSessionController(props, provisionalLaunch)
  useRecheckNativeChatFileLinksWhenTurnEnds(controller.isWorking)
  const { composerError, reportComposerError } = useNativeChatComposerError(
    controller.commandRefusalCauses,
    props.sessionId
  )
  const { optionPickerRequest, setOptionPickerRequest, transcriptResetCount } =
    useNativeChatSessionSwapState(props.sessionId, controller.epoch, controller.contextClear.clears)
  const historyPhase = structuredChatHistoryPhase(provisionalLaunch, controller.status)
  const hostOutage = useNativeChatHostOutage(props.target)
  const hostNotice = useNativeChatHostOutageNotice(hostOutage)
  const session = useStructuredChatLiveSession(
    controller,
    historyPhase,
    props.sessionId,
    props.agent,
    hostOutage === null
  )
  const agentLabel = structuredAgentLabel(props.agent)
  const hostSendGate = useNativeChatHostSendGate(props.target, props.agent, hostOutage)
  const hostHeld = hostSendGate.sendBlockedReason !== null
  const submits = useSubmitReveal(controller, provisionalLaunch.retry, hostHeld, focusComposer)
  const workerApprovalParty = nativeChatWorkerApprovalParty(props)
  const promptResponse = useStructuredPromptResponseHold(submits.respond)
  const needsFailureFacts =
    submits.queuedMessages.cards.some((card) => card.state === 'returned') ||
    controller.submissions.some(
      (submission) => submission.dispatchState === 'rejected' && !dispatchWasWithdrawn(submission)
    )
  const startFailures = useStructuredAgentSessionStartFailureFacts(
    controller.journalItems,
    needsFailureFacts || props.agent === 'claude' || props.agent === 'antigravity',
    controller.submissions
  )
  const deliveryNotices = useStructuredAgentSessionDeliveryNotices({
    pending: controller.pending,
    submissions: controller.submissions,
    journalItems: controller.journalItems,
    startFailures,
    agentName: agentLabel
  })
  // A lost contact is the host notice's to say; the read adds only a refusal the host sent.
  const readFailure =
    controller.status === 'error' && !(hostOutage && !controller.readRefusal)
      ? structuredAgentSessionReadFailureNotice(controller.readRefusal)
      : null
  // Final read refusal replaces the pane because no existing action can succeed.
  const viewState = selectNativeChatViewState(session, { readRetries: readFailure?.final !== true })
  const imageRuntimeContext = useNativeChatImageRuntimeContext(props.tabId)
  const handOff = useNativeChatHandOff({
    pane: props,
    directory: fileLinkContext,
    messages: controller.messages,
    epoch: controller.epoch,
    focusComposer
  })
  const paneCommands = useStructuredNativeChatPaneCommands({
    pane: props,
    handOff,
    sessionContext: controller,
    ownerWorktreeId,
    composerRef,
    rewind: controller.rewind.surface
  })
  const prompt = useBotLinkPrompt(props.sessionId, controller.prompts)
  // Unknown prompts leave the composer usable; a send starts a turn whose cancel can resolve them.
  const promptsUnanswerable = pendingPromptsAllUnanswerableHere(controller.prompts)
  // A bot's page whose server is down keeps its last read; the recovery card stands in for the composer.
  const pageBot = useBotForWorkspace(ownerWorktreeId ?? null)
  const botServerDown = pageBot !== null && hostOutage !== null && hostOutage.kind !== 'stopped'
  const subagents = useStructuredNativeChatSubagents({ ...props, paneKey, controller })
  const composerShown =
    (prompt === null || promptsUnanswerable) && readFailure?.final !== true && !botServerDown
  // An owned prompt keeps its card; otherwise a missing program leaves the composer disabled.
  const installLayout = viewState.kind === 'empty' ? 'hero' : 'strip'
  const install = useNativeChatInstallSlot(props, agentLabel, installLayout)
  const surface = useNativeChatSurface({
    tabId: props.tabId,
    sessionId: props.sessionId,
    isVisible: props.isVisible,
    isFocusedGroup: props.isFocusedGroup,
    composerRef,
    questionAnswerInputRef,
    transcriptRef: submits.messageListRef,
    fileLinkContext,
    composerReady: composerShown && install.slot.kind !== 'install',
    surfaceReady: !composerShown || install.slot.kind === 'install',
    conversationShown: viewState.kind === 'ready',
    ...paneCommands
  })
  const forks = useNativeChatPaneFork(props, controller, ownerWorktreeId)
  const transport = useNativeChatStructuredComposerTransport({
    props,
    controller,
    forks,
    sendThroughLaunch: provisionalLaunch.sendThroughLaunch,
    starting: provisionalLaunch.starting,
    transportEnabled: provisionalLaunch.transportEnabled,
    worktreeId: ownerWorktreeId ?? undefined,
    optionPickerRequest,
    setOptionPickerRequest,
    onError: reportComposerError,
    reveal: submits,
    sendBlockedReason: hostSendGate.sendBlockedReason ?? install.sendBlockedReason
  })
  const continuation = useNativeChatInterruptedContinuation({
    ...controller,
    target: props.target,
    agent: props.agent,
    sessionId: props.sessionId,
    isWorking: controller.isWorking || hostHeld,
    reportComposerError,
    focusComposer,
    transport
  })

  const bot = useNativeChatBotHome(session, controller, transport, ownerWorktreeId, hostExecution)

  const { setup, notices } = useNativeChatStructuredPaneNotices({
    props,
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
    hostSendGate,
    hostNotice: botServerDown ? null : hostNotice,
    kickoffSignIn: bot.signInOwed
  })
  const usageDock = {
    shown: !readFailure?.final,
    composerShown,
    answerablePrompt: prompt !== null && !promptsUnanswerable,
    rootRef: surface.rootRef,
    questionAnswerInputRef,
    focusComposer
  }
  const usageProviderProps = {
    recovery: controller,
    pane: props,
    directory: fileLinkContext,
    view: continuation.view,
    dock: usageDock
  }
  return (
    <NativeChatAntigravityAuthProvider target={install.antigravityAuth}>
      <NativeChatSlackMirrorContext.Provider value={slackMirror}>
<<<<<<< ours
        <NativeChatSurface
          surface={surface}
          working={controller.isWorking}
          className="relative [container-type:size]"
        >
          <NativeChatSubagentSheetLayer {...subagents.layer}>
            {nativeChatPaneHeader(props, ownerWorktreeId, surface.appearance.colorScheme, handOff)}
            <NativeChatWorkerAutoCloseBanner pane={props} />
            <NativeChatDockTranscript>
              <NativeChatWorkerChipHost chip={subagents.chip}>
                <NativeChatContextClearFade
                  clearing={controller.contextClear.clearing && viewState.kind !== 'error'}
                  overlay={
                    <NativeChatSurfaceFindBar surface={surface} isVisible={props.isVisible} />
=======
        <NativeChatCrewContext.Provider value={crew}>
          <NativeChatSurface
            surface={surface}
            working={controller.isWorking}
            className="relative [container-type:size]"
            {...gentSkin}
          >
            <NativeChatSubagentSheetLayer {...subagents.layer}>
              {nativeChatPaneHeader(
                props,
                ownerWorktreeId,
                surface.appearance.colorScheme,
                handOff
              )}
              <NativeChatWorkerAutoCloseBanner pane={props} />
              <NativeChatDockTranscript>
                <NativeChatWorkerChipHost chip={subagents.chip}>
                  <NativeChatContextClearFade
                    clearing={controller.contextClear.clearing && viewState.kind !== 'error'}
                    overlay={
                      <NativeChatSurfaceFindBar surface={surface} isVisible={props.isVisible} />
                    }
                  >
                    {viewState.kind !== 'ready' ? (
                      <NativeChatHistoryPlaceholder
                        kind={viewState.kind}
                        readFailure={readFailure}
                        cue={historyPhase !== 'unread'}
                        pane={{ slot: install.slot, agent: props.agent, tabId: props.tabId }}
                      />
                    ) : (
                      <NativeChatRowActionsProvider pane={props} chat={submits.rows} forks={forks}>
                        <NativeChatOrcaStopContext.Provider value={continuation.view}>
                          <NativeChatHostSetupContext.Provider value={setup}>
                            <NativeChatWorkerApprovalTimeline
                              party={workerApprovalParty}
                              target={props.target}
                            >
                              {(timedRows) => (
                                <NativeChatSubagentTranscripts
                                  find={surface.find}
                                  // A rewind or a /clear replaces the conversation; nothing the old one held carries over.
                                  key={`${controller.epoch}:${controller.contextClear.clears}`}
                                  paneKey={paneKey}
                                  ref={submits.messageListRef}
                                  session={session}
                                  journalItems={controller.journalItems}
                                  journalSubmissions={controller.submissions}
                                  journalLatestTurn={controller.latestTurn}
                                  journalHostWork={controller.hostWork}
                                  subagentRoster={controller.subagentRoster}
                                  railOutline={controller.railOutline}
                                  isVisible={props.isVisible}
                                  isWorking={controller.isWorking}
                                  runningTurnId={controller.turnId}
                                  expandSignal={false}
                                  workingStartedAt={controller.workingStartedAt}
                                  settledTurns={controller.settledTurns}
                                  awaitingInput={prompt === null ? null : 'shown'}
                                  turnActivity={controller.turnActivity}
                                  stopping={bot.stopControls.stopping}
                                  structuredAttachments
                                  runtimeContext={imageRuntimeContext}
                                  deliveryNotices={deliveryNotices}
                                  {...{ turnBot, botHome: bot.kickoff, timedRows }}
                                  workerChip={<NativeChatWorkerChipSlot />}
                                />
                              )}
                            </NativeChatWorkerApprovalTimeline>
                          </NativeChatHostSetupContext.Provider>
                        </NativeChatOrcaStopContext.Provider>
                      </NativeChatRowActionsProvider>
                    )}
                  </NativeChatContextClearFade>
                </NativeChatWorkerChipHost>
              </NativeChatDockTranscript>
              <NativeChatUsageLimitActionsProvider {...usageProviderProps}>
                {subagents.dock}
                {subagents.pairedAsks}
                {prompt ? null : (
                  <NativeChatStructuredComposerTabStrips
                    runtimeContext={imageRuntimeContext}
                    threadGoal={controller.threadGoal}
                    transport={transport}
                    isWorking={controller.isWorking}
                    isVisible={props.isVisible}
                    turnId={controller.turnId}
                    workingStartedAt={controller.workingStartedAt}
                    target={props.target}
                    focusComposer={focusComposer}
                  />
                )}
                {composerShown ? null : <NativeChatPromptSlotNotices notices={notices} />}
                {subagents.promptSlot(
                  <NativeChatStructuredPromptCard
                    key={prompt ? `${prompt.itemId}:${prompt.revision}` : undefined}
                    prompt={prompt}
                    promptResponse={promptResponse}
                    onCancel={() => cancelStructuredPrompt(controller, prompt)}
                    shouldFocus={!promptsUnanswerable && props.isVisible && props.isFocusedGroup}
                    answerInputRef={questionAnswerInputRef}
                  />
                )}
                {nativeChatStructuredAsyncQuestion(props, controller, session, transport, submits)}
                <NativeChatQueuedMessageList
                  controller={submits.queuedMessages}
                  chatWorktreeId={ownerWorktreeId ?? null}
                  agentName={agentLabel}
                  statedFailures={startFailures}
                  steerHeld={bot.stopControls.stopping || hostHeld}
                  focusComposer={focusComposer}
                  editAttachTo={{ terminalTabId: props.tabId, agent: props.agent, transport }}
                />
                <NativeChatStructuredDockFooter
                  pane={props}
                  paneKey={paneKey}
                  composerRef={composerRef}
                  composerShown={composerShown}
                  botServerDown={botServerDown}
                  hostOutage={hostOutage}
                  install={install}
                  agentLabel={agentLabel}
                  setupFailedInCard={viewState.kind === 'ready' && bot.setupFailed}
                  composerStopControls={bot.stopControls.composer}
                  steerHead={
                    bot.stopControls.stopping ? undefined : submits.queuedMessages.steerHead
>>>>>>> theirs
                  }
                >
                  {viewState.kind !== 'ready' ? (
                    <NativeChatHistoryPlaceholder
                      kind={viewState.kind}
                      readFailure={readFailure}
                      cue={historyPhase !== 'unread'}
                      pane={{ slot: install.slot, agent: props.agent, tabId: props.tabId }}
                    />
                  ) : (
                    <NativeChatRowActionsProvider pane={props} chat={submits.rows} forks={forks}>
                      <NativeChatOrcaStopContext.Provider value={continuation.view}>
                        <NativeChatHostSetupContext.Provider value={setup}>
                          <NativeChatWorkerApprovalTimeline
                            party={workerApprovalParty}
                            target={props.target}
                          >
                            {(timedRows) => (
                              <NativeChatSubagentTranscripts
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
                                subagentRoster={controller.subagentRoster}
                                railOutline={controller.railOutline}
                                isVisible={props.isVisible}
                                isWorking={controller.isWorking}
                                runningTurnId={controller.turnId}
                                expandSignal={false}
                                workingStartedAt={controller.workingStartedAt}
                                settledTurns={controller.settledTurns}
                                awaitingInput={prompt === null ? null : 'shown'}
                                turnActivity={controller.turnActivity}
                                stopping={bot.stopControls.stopping}
                                structuredAttachments
                                runtimeContext={imageRuntimeContext}
                                deliveryNotices={deliveryNotices}
                                {...{ turnBot, botHome: bot.kickoff, timedRows }}
                                workerChip={<NativeChatWorkerChipSlot />}
                              />
                            )}
                          </NativeChatWorkerApprovalTimeline>
                        </NativeChatHostSetupContext.Provider>
                      </NativeChatOrcaStopContext.Provider>
                    </NativeChatRowActionsProvider>
                  )}
                </NativeChatContextClearFade>
              </NativeChatWorkerChipHost>
            </NativeChatDockTranscript>
            <NativeChatUsageLimitActionsProvider {...usageProviderProps}>
              {subagents.dock}
              {subagents.pairedAsks}
              {prompt ? null : (
                <NativeChatStructuredComposerTabStrips
                  runtimeContext={imageRuntimeContext}
                  threadGoal={controller.threadGoal}
                  transport={transport}
                  isWorking={controller.isWorking}
                  isVisible={props.isVisible}
                  turnId={controller.turnId}
                  workingStartedAt={controller.workingStartedAt}
                  target={props.target}
                  focusComposer={focusComposer}
                />
              )}
              {composerShown ? null : <NativeChatPromptSlotNotices notices={notices} />}
              {subagents.promptSlot(
                <NativeChatStructuredPromptCard
                  key={prompt ? `${prompt.itemId}:${prompt.revision}` : undefined}
                  prompt={prompt}
                  promptResponse={promptResponse}
                  onCancel={() => cancelStructuredPrompt(controller, prompt)}
                  shouldFocus={!promptsUnanswerable && props.isVisible && props.isFocusedGroup}
                  answerInputRef={questionAnswerInputRef}
                />
              )}
              {nativeChatStructuredAsyncQuestion(props, controller, session, transport, submits)}
              <NativeChatQueuedMessageList
                controller={submits.queuedMessages}
                chatWorktreeId={ownerWorktreeId ?? null}
                agentName={agentLabel}
                statedFailures={startFailures}
                steerHeld={bot.stopControls.stopping || hostHeld}
                focusComposer={focusComposer}
                editAttachTo={{ terminalTabId: props.tabId, agent: props.agent, transport }}
              />
              <NativeChatStructuredDockFooter
                pane={props}
                paneKey={paneKey}
                composerRef={composerRef}
                composerShown={composerShown}
                botServerDown={botServerDown}
                hostOutage={hostOutage}
                install={install}
                agentLabel={agentLabel}
                setupFailedInCard={viewState.kind === 'ready' && bot.setupFailed}
                composerStopControls={bot.stopControls.composer}
                steerHead={bot.stopControls.stopping ? undefined : submits.queuedMessages.steerHead}
                transport={transport}
                notices={notices}
                messages={session.messages}
              />
            </NativeChatUsageLimitActionsProvider>
          </NativeChatSubagentSheetLayer>
          {handOff.dialog}
        </NativeChatSurface>
      </NativeChatSlackMirrorContext.Provider>
    </NativeChatAntigravityAuthProvider>
  )
}
