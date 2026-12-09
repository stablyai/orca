import { useRef } from 'react'
import type { useNativeChatProvisionalLaunch } from './host-access/use-native-chat-provisional-launch'
import { useStructuredAgentSession } from './session/structured/use-structured-agent-session'
import type { NativeChatStructuredViewProps } from './native-chat-view-types'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { nativeChatQueueFollowUps } from '../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { NativeChatComposerHandle } from './composer/native-chat-composer-types'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { useAppStore } from '@/store/index'
import { useNativeChatRewindHost } from './messages/actions/use-native-chat-rewind-host'
import { useStructuredAgentSessionHostExecution } from '@/components/native-chat/session/status/structured-agent-session-status-hooks'
import { dispatchWasWithdrawn } from '../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { useStructuredAgentSessionStartFailureFacts } from '@/components/native-chat/messages/notices/use-structured-agent-session-start-failure-facts'
import { useStructuredAgentSessionDeliveryNotices } from '@/components/native-chat/session/structured/delivery/use-structured-agent-session-delivery-notices'
import { structuredAgentSessionReadFailureNotice } from '@/components/native-chat/messages/notices/structured-agent-session-read-failure-notice'
import {
  useNativeChatHostOutage,
  type NativeChatHostOutage
} from './host-access/use-native-chat-host-outage'
import { useNativeChatHostOutageNotice } from './host-access/use-native-chat-host-outage-notice'
import { useNativeChatHostSendGate } from './host-access/use-native-chat-host-send-gate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { structuredChatHistoryPhase } from './session/status/native-chat-view-state'
import { useStructuredChatLiveSession } from './session/structured/use-structured-chat-live-session'

export function useNativeChatStructuredSessionController(
  props: Omit<NativeChatStructuredViewProps, 'mode'>,
  provisionalLaunch: ReturnType<typeof useNativeChatProvisionalLaunch>
) {
  // The host's own word on whether the provider child has answered startup yet.
  const hostExecution = useStructuredAgentSessionHostExecution(props.sessionId, props.target)
  const activeAgent = hostExecution.agent ?? props.agent
  const activeProps = activeAgent === props.agent ? props : { ...props, agent: activeAgent }
  const paneKey = chatPaneKey(props.sessionId)
  // Chat-wide preference; an alternate send flips it for one message.
  const queueFollowUps = useAppStore((store) => nativeChatQueueFollowUps(store.settings))
  const composerRef = useRef<NativeChatComposerHandle>(null)
  // Paste target while a question card replaces the composer.
  const questionAnswerInputRef = useRef<HTMLTextAreaElement>(null)
  const { rewindHost, focusComposer } = useNativeChatRewindHost(activeProps, composerRef)
  const controller = useStructuredAgentSession({
    ...activeProps,
    // Why: Stop and a queued card's Edit give text back to the conversation's draft, as the composer keeps it.
    composerScopeKey: structuredAgentSessionDraftScopeKey(props.sessionId),
    queueFollowUps,
    hostStopping: hostExecution.stopping,
    hostOptionStamp: hostExecution.optionStamp,
    providerStarting: hostExecution.phase === 'starting',
    // A start's own verdict (a signed-out agent) exists only once that start is proven.
    providerRunning: hostExecution.phase === 'ready',
    rewind: rewindHost,
    transportEnabled: provisionalLaunch.transportEnabled,
    ...(provisionalLaunch.launch ? { launch: provisionalLaunch.launch } : {})
  })
  return { hostExecution, paneKey, composerRef, questionAnswerInputRef, focusComposer, controller }
}

export function useNativeChatStructuredSessionDiagnostics(args: {
  controller: ReturnType<typeof useStructuredAgentSession>
  queuedCards: readonly { state: string }[]
  activeAgent: NativeChatStructuredViewProps['agent']
  agentLabel: string
  hostOutage: NativeChatHostOutage | null
}) {
  const { controller, queuedCards, activeAgent, agentLabel, hostOutage } = args
  const needsFailureFacts =
    queuedCards.some((card) => card.state === 'returned') ||
    controller.submissions.some(
      (submission) => submission.dispatchState === 'rejected' && !dispatchWasWithdrawn(submission)
    )
  const startFailures = useStructuredAgentSessionStartFailureFacts(
    controller.journalItems,
    needsFailureFacts || activeAgent === 'claude' || activeAgent === 'antigravity',
    controller.submissions
  )
  const deliveryNotices = useStructuredAgentSessionDeliveryNotices({
    ...controller,
    startFailures,
    agentName: agentLabel
  })
  const readFailure =
    controller.status === 'error' && !(hostOutage && !controller.readRefusal)
      ? structuredAgentSessionReadFailureNotice(controller.readRefusal)
      : null
  return { startFailures, deliveryNotices, readFailure }
}

export function useNativeChatStructuredHostState(args: {
  props: Omit<NativeChatStructuredViewProps, 'mode'>
  activeAgent: NativeChatStructuredViewProps['agent']
  provisionalLaunch: ReturnType<typeof useNativeChatProvisionalLaunch>
  controller: ReturnType<typeof useStructuredAgentSession>
}) {
  const { props, activeAgent, provisionalLaunch, controller } = args
  const historyPhase = structuredChatHistoryPhase(provisionalLaunch, controller)
  const hostOutage = useNativeChatHostOutage(props.target)
  const hostNotice = useNativeChatHostOutageNotice(hostOutage)
  const session = useStructuredChatLiveSession(
    controller,
    historyPhase,
    props.sessionId,
    activeAgent,
    hostOutage === null
  )
  const agentLabel = structuredAgentLabel(activeAgent)
  const hostSendGate = useNativeChatHostSendGate(props.target, activeAgent, hostOutage)
  return {
    historyPhase,
    hostOutage,
    hostNotice,
    session,
    agentLabel,
    hostSendGate,
    hostHeld: hostSendGate.sendBlockedReason !== null
  }
}
