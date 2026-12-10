import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { MessageSquareDashed } from 'lucide-react'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { nativeChatQueueFollowUps } from '../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { pendingPromptsAllUnanswerableHere } from '../../../../../shared/agent-session/requests/prompts/agent-session-approval-subject'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { NativeChatPaneFileDropSurface } from '../attachments/intake/NativeChatPaneFileDropSurface'
import { NativeChatComposerEditorOwner } from '../composer/editor/native-chat-composer-editor-owner'
import { NativeChatComposer } from '../composer/NativeChatComposer'
import type { NativeChatComposerHandle } from '../composer/native-chat-composer-types'
import { useNativeChatComposerError } from '../composer/controls/use-native-chat-composer-notice'
import { useNativeChatStructuredComposerTransport } from '../composer/submit/use-native-chat-structured-composer-transport'
import { structuredAgentSessionDraftScopeKey } from '../drafts/native-chat-draft-scope'
import { NativeChatMessageList } from '../NativeChatMessageList'
import { useStructuredNativeChatSubmitReveal } from '../pane/actions/use-structured-native-chat-submit-reveal'
import { NativeChatViewTabContext } from '../pane/ownership/native-chat-view-memory'
import { NativeChatStructuredPromptCard } from '../prompts/NativeChatStructuredPromptCard'
import { useStructuredPromptResponseHold } from '../prompts/use-structured-prompt-response-hold'
import { NativeChatQueuedMessageList } from '../queue/NativeChatQueuedMessageList'
import { useStructuredAgentSessionDeliveryNotices } from '../session/structured/delivery/use-structured-agent-session-delivery-notices'
import { useStructuredAgentSession } from '../session/structured/use-structured-agent-session'
import { useStructuredChatLiveSession } from '../session/structured/use-structured-chat-live-session'
import { cancelStructuredPrompt } from '../session/structured/writes/native-chat-structured-stop-controls'
import { useStructuredAgentSessionHostExecution } from '../session/status/structured-agent-session-status-hooks'
import { useNativeChatHostOutage } from '../host-access/use-native-chat-host-outage'
import { useNativeChatHostSendGate } from '../host-access/use-native-chat-host-send-gate'
import type { NativeChatOptionPickerRequest } from '../session/options/controls/native-chat-option-picker-request'

const EMPTY_FORKS = { fork: undefined, sideChat: undefined }
const NO_START_FAILURES = [] as const
const noopRetry = (): void => {}

type NativeChatSidePanelBodyProps = {
  sideSessionId: string
  parentTabId: string
  worktreeId: string
  target: RuntimeClientTarget
  agent: AgentType
  isVisible: boolean
  imageRuntimeContext: RuntimeFileOperationArgs | null
  composerRef: RefObject<NativeChatComposerHandle | null>
  pendingQuote: string | null
  onConsumePendingQuote: () => string | null
  onMessageSent: () => void
}

/** Isolates editor ownership and retained view guards so the side composer never collides with the main chat. */
export function NativeChatSidePanelBody(props: NativeChatSidePanelBodyProps): React.JSX.Element {
  const sideViewTab = useMemo(
    () => ({
      tabId: props.parentTabId,
      worktreeId: props.worktreeId,
      conversation: `side-panel:${props.sideSessionId}`
    }),
    [props.parentTabId, props.sideSessionId, props.worktreeId]
  )
  return (
    <NativeChatViewTabContext value={sideViewTab}>
      <NativeChatComposerEditorOwner>
        <NativeChatSidePanelSessionContent {...props} sideTabId={sideViewTab.tabId} />
      </NativeChatComposerEditorOwner>
    </NativeChatViewTabContext>
  )
}

function NativeChatSidePanelSessionContent({
  sideSessionId,
  sideTabId,
  worktreeId,
  target,
  agent,
  isVisible,
  imageRuntimeContext,
  composerRef,
  pendingQuote,
  onConsumePendingQuote,
  onMessageSent
}: NativeChatSidePanelBodyProps & { sideTabId: string }): React.JSX.Element {
  const t = useTranslate()
  const questionAnswerInputRef = useRef<HTMLTextAreaElement>(null)
  const paneKey = chatPaneKey(sideSessionId)
  const draftScopeKey = structuredAgentSessionDraftScopeKey(sideSessionId)
  const hostExecution = useStructuredAgentSessionHostExecution(sideSessionId, target)
  const activeAgent = hostExecution.agent ?? agent
  const queueFollowUps = useAppStore((store) => nativeChatQueueFollowUps(store.settings))
  const hostOutage = useNativeChatHostOutage(target)
  const hostSendGate = useNativeChatHostSendGate(target, activeAgent, hostOutage)
  const hostHeld = hostSendGate.sendBlockedReason !== null
  const [optionPickerRequest, setOptionPickerRequest] =
    useState<NativeChatOptionPickerRequest | null>(null)

  const focusSideComposer = useCallback(() => {
    composerRef.current?.focus()
  }, [composerRef])

  const controller = useStructuredAgentSession({
    sessionId: sideSessionId,
    target,
    agent: activeAgent,
    isVisible,
    composerScopeKey: draftScopeKey,
    queueFollowUps,
    hostStopping: hostExecution.stopping,
    hostOptionStamp: hostExecution.optionStamp,
    providerStarting: hostExecution.phase === 'starting',
    providerRunning: hostExecution.phase === 'ready',
    transportEnabled: true
  })

  const submits = useStructuredNativeChatSubmitReveal(
    controller,
    noopRetry,
    hostHeld,
    focusSideComposer
  )
  const promptResponse = useStructuredPromptResponseHold(submits.respond)
  const activePrompt = controller.prompts[0] ?? null
  const promptsUnanswerable = pendingPromptsAllUnanswerableHere(controller.prompts)
  const composerShown = activePrompt === null || promptsUnanswerable

  const { composerError, reportComposerError } = useNativeChatComposerError(
    controller.commandRefusalCauses,
    sideSessionId
  )
  const agentLabel = structuredAgentLabel(activeAgent)
  const session = useStructuredChatLiveSession(
    controller,
    controller.status === 'ready' ? 'known' : 'reading',
    sideSessionId,
    activeAgent,
    hostOutage === null
  )
  const deliveryNotices = useStructuredAgentSessionDeliveryNotices({
    ...controller,
    startFailures: NO_START_FAILURES,
    agentName: agentLabel
  })

  const sendThroughLaunch = useCallback(
    (_text: string, _requiresSession: boolean, send: () => boolean | 'queued') => {
      const outcome = send()
      if (outcome === true) {
        onMessageSent()
      }
      return outcome
    },
    [onMessageSent]
  )

  const transport = useNativeChatStructuredComposerTransport({
    props: {
      agent: activeAgent,
      sessionId: sideSessionId,
      tabId: sideTabId,
      target,
      isVisible
    },
    controller,
    forks: EMPTY_FORKS,
    sendThroughLaunch,
    starting: false,
    transportEnabled: true,
    worktreeId,
    optionPickerRequest,
    setOptionPickerRequest,
    onError: reportComposerError,
    reveal: submits,
    sendBlockedReason: hostSendGate.sendBlockedReason
  })

  useEffect(() => {
    if (!composerShown || !pendingQuote || !composerRef.current?.acceptsText()) {
      return
    }
    const taken = onConsumePendingQuote()
    if (taken) {
      composerRef.current.appendText(taken)
    }
  }, [composerRef, composerShown, onConsumePendingQuote, pendingQuote])

  useEffect(() => {
    if (isVisible && composerShown) {
      composerRef.current?.focus()
    }
  }, [composerRef, composerShown, isVisible, sideSessionId])

  const notices = useMemo(
    () =>
      composerError ? [{ key: 'side-panel-error', kind: 'error' as const, ...composerError }] : [],
    [composerError]
  )

  const isEmpty = session.messages.length === 0 && !controller.isWorking

  return (
    <NativeChatPaneFileDropSurface className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col">
        {isEmpty ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
            <MessageSquareDashed className="size-5 text-chat-foreground-faint" />
            <p className="text-sm font-medium text-chat-foreground-strong">
              {t('components.native-chat.sidePanel.emptyTitle', 'Ask a side question')}
            </p>
            <p className="max-w-xs text-xs text-chat-foreground-faint">
              {t(
                'components.native-chat.sidePanel.emptyDescription',
                'Automatically stays in sync with new turns in the main chat without interrupting it. Quote text or paste screenshots here.'
              )}
            </p>
          </div>
        ) : (
          <NativeChatMessageList
            ref={submits.messageListRef}
            session={session}
            journalItems={controller.journalItems}
            journalSubmissions={controller.submissions}
            journalLatestTurn={controller.latestTurn}
            journalHostWork={controller.hostWork}
            subagentRoster={controller.subagentRoster}
            isVisible={isVisible}
            isWorking={controller.isWorking}
            expandSignal={false}
            workingStartedAt={controller.workingStartedAt}
            settledTurns={controller.settledTurns}
            awaitingInput={activePrompt === null ? null : 'shown'}
            turnActivity={controller.turnActivity}
            structuredAttachments
            runtimeContext={imageRuntimeContext}
            deliveryNotices={deliveryNotices}
          />
        )}
      </div>
      <div className="shrink-0">
        {activePrompt ? (
          <NativeChatStructuredPromptCard
            key={`${activePrompt.itemId}:${activePrompt.revision}`}
            prompt={activePrompt}
            promptResponse={promptResponse}
            declineReply={{ send: transport.send, sessionId: sideSessionId, agentLabel }}
            onCancel={() => cancelStructuredPrompt(controller, activePrompt)}
            shouldFocus={!promptsUnanswerable && isVisible}
            answerInputRef={questionAnswerInputRef}
            attachTo={{
              target,
              paneKey,
              tabId: sideTabId,
              worktreeId,
              sessionId: sideSessionId,
              runtimeEnvironmentId: transport.runtimeEnvironmentId
            }}
          />
        ) : null}
        <NativeChatQueuedMessageList
          controller={submits.queuedMessages}
          chatWorktreeId={worktreeId}
          agentName={agentLabel}
          statedFailures={NO_START_FAILURES}
          steerHeld={hostHeld}
          focusComposer={focusSideComposer}
          editAttachTo={{ terminalTabId: sideTabId, agent: activeAgent, transport }}
        />
        {composerShown ? (
          <NativeChatComposer
            ref={composerRef}
            terminalTabId={sideTabId}
            paneKey={paneKey}
            draftScopeKey={draftScopeKey}
            targetPtyId={null}
            agent={activeAgent}
            isWorking={controller.isWorking}
            onStop={() => void controller.cancel(controller.turnId ?? undefined)}
            structuredTransport={transport}
            notices={notices}
            recallSource={{ messages: session.messages, withoutImageMarkers: true }}
          />
        ) : null}
      </div>
    </NativeChatPaneFileDropSurface>
  )
}
