import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { MessageSquareDashed } from 'lucide-react'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { nativeChatQueueFollowUps } from '../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { NativeChatPaneFileDropSurface } from '../attachments/intake/NativeChatPaneFileDropSurface'
import { NativeChatComposer } from '../composer/NativeChatComposer'
import type { NativeChatComposerHandle } from '../composer/native-chat-composer-types'
import { useNativeChatComposerError } from '../composer/controls/use-native-chat-composer-notice'
import { useNativeChatStructuredComposerTransport } from '../composer/submit/use-native-chat-structured-composer-transport'
import { structuredAgentSessionDraftScopeKey } from '../drafts/native-chat-draft-scope'
import { NativeChatMessageList } from '../NativeChatMessageList'
import type { NativeChatMessageListHandle } from '../messages/actions/use-native-chat-reveal-latest'
import { useStructuredAgentSessionDeliveryNotices } from '../session/structured/delivery/use-structured-agent-session-delivery-notices'
import { useStructuredAgentSession } from '../session/structured/use-structured-agent-session'
import { useStructuredChatLiveSession } from '../session/structured/use-structured-chat-live-session'
import { useStructuredAgentSessionHostExecution } from '../session/status/structured-agent-session-status-hooks'
import { useNativeChatHostOutage } from '../host-access/use-native-chat-host-outage'
import { useNativeChatHostSendGate } from '../host-access/use-native-chat-host-send-gate'
import type { NativeChatOptionPickerRequest } from '../session/options/controls/native-chat-option-picker-request'

const EMPTY_FORKS = { fork: undefined, sideChat: undefined }
const NO_START_FAILURES = [] as const

export function NativeChatSidePanelBody({
  sideSessionId,
  parentTabId,
  worktreeId,
  target,
  agent,
  isVisible,
  imageRuntimeContext,
  composerRef,
  pendingQuote,
  onConsumePendingQuote,
  onMessageSent
}: {
  sideSessionId: string
  parentTabId: string
  worktreeId: string
  target: RuntimeClientTarget
  agent: AgentType
  isVisible: boolean
  imageRuntimeContext: RuntimeFileOperationArgs | null
  composerRef: RefObject<NativeChatComposerHandle | null>
  pendingQuote: string | null
  onConsumePendingQuote: () => void
  onMessageSent: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const messageListRef = useRef<NativeChatMessageListHandle | null>(null)
  const paneKey = chatPaneKey(sideSessionId)
  const draftScopeKey = structuredAgentSessionDraftScopeKey(sideSessionId)
  const hostExecution = useStructuredAgentSessionHostExecution(sideSessionId, target)
  const activeAgent = hostExecution.agent ?? agent
  const queueFollowUps = useAppStore((store) => nativeChatQueueFollowUps(store.settings))
  const hostOutage = useNativeChatHostOutage(target)
  const hostSendGate = useNativeChatHostSendGate(target, activeAgent, hostOutage)
  const [optionPickerRequest, setOptionPickerRequest] =
    useState<NativeChatOptionPickerRequest | null>(null)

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

  const revealLatest = useCallback(() => {
    messageListRef.current?.revealLatest?.()
  }, [])

  const reveal = useMemo(
    () => ({
      revealLatest,
      captureRevealLatest: () => revealLatest
    }),
    [revealLatest]
  )

  const sendThroughLaunch = useCallback(
    (_text: string, _requiresSession: boolean, send: () => boolean | 'queued') => {
      const outcome = send()
      if (outcome) {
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
      tabId: parentTabId,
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
    reveal,
    sendBlockedReason: hostSendGate.sendBlockedReason
  })

  useEffect(() => {
    if (!pendingQuote || !composerRef.current?.acceptsText()) {
      return
    }
    composerRef.current.appendText(pendingQuote)
    onConsumePendingQuote()
  }, [composerRef, onConsumePendingQuote, pendingQuote])

  useEffect(() => {
    if (isVisible) {
      composerRef.current?.focus()
    }
  }, [composerRef, isVisible, sideSessionId])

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
            ref={messageListRef}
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
            turnActivity={controller.turnActivity}
            structuredAttachments
            runtimeContext={imageRuntimeContext}
            deliveryNotices={deliveryNotices}
          />
        )}
      </div>
      <div className="shrink-0">
        <NativeChatComposer
          ref={composerRef}
          terminalTabId={parentTabId}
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
      </div>
    </NativeChatPaneFileDropSurface>
  )
}
