import type {
  StructuredAgentSessionSendControl,
  StructuredAgentSessionAttachment
} from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  structuredAgentSessionSendWire,
  structuredAgentSessionSendDelivery
} from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-delivery'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY } from '../../../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { AGENT_SESSION_STEER_DRAFT_RUNTIME_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { StructuredAgentSessionSendRequest } from './structured-agent-session-send-slot'
import { useCallback, useEffect, useEffectEvent, useSyncExternalStore } from 'react'
import type { AgentJournalCursor } from '../../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalSubmission } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  structuredAgentSessionQueueRequest,
  structuredAgentSessionSendSteers,
  type StructuredAgentSessionQueueDelivery
} from '../../../queue/structured-agent-session-queue-request'
import {
  sendStructuredAgentSessionMessage,
  settleStructuredAgentSessionSendsFromJournal,
  stopStructuredAgentSessionSends
} from './structured-agent-session-message-sender'
import {
  getStructuredAgentSessionPendingSends,
  getStructuredAgentSessionSendNotice,
  structuredAgentSessionSendsHeld,
  structuredAgentSessionSendOut,
  subscribeToStructuredAgentSessionPendingSends
} from './structured-agent-session-pending-sends'
import { noteStructuredAgentSessionFence } from './structured-agent-session-send-attempt'
import { recoverLegacyStructuredAgentSessionOutbox } from './structured-agent-session-legacy-outbox'
import { pendingSendsOutsideQueuedCards } from '../../../queue/structured-agent-session-sending-queued-cards'
import { useNativeChatPaneLifetimeEffect } from '../../../pane/ownership/native-chat-pane-lifetime'

/** The open chat's view of its sends: they live in the sender, which works without this view. */
export function useStructuredAgentSessionSends(args: {
  sessionId: string
  target: RuntimeClientTarget
  activeAgent: string
  fence: number | null
  cursor?: AgentJournalCursor | null
  submissions: readonly AgentJournalSubmission[]
  queuedMessageIds: readonly string[]
  queue: StructuredAgentSessionQueueDelivery
  /** The chat's history has loaded, so its rows and cards can answer for a legacy copy. */
  historyLoaded: boolean
  /** Whether a new send that asks to be queued waits as a card. */
  isWorking?: boolean
  /** The chat reads Stopping: a send made now is drawn after the turn being stopped. */
  stopping?: boolean
  /** The composer's model and effort each send carries; undefined to a host that takes none. */
  sendSelection?: () =>
    | Pick<StructuredAgentSessionSendControl, 'options' | 'selection' | 'optionsAgent'>
    | undefined
  sendOptions?: () => Readonly<Record<string, string>> | undefined
}) {
  const {
    activeAgent,
    cursor,
    fence,
    historyLoaded,
    isWorking = false,
    queue,
    queuedMessageIds,
    sendOptions,
    sendSelection,
    sessionId,
    stopping,
    submissions,
    target
  } = args
  // An older host refuses a send body carrying `skills`; there the `$name` text stands alone.
  const takesSkills =
    useStructuredAgentSessionHostCapabilityState(
      target,
      AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY
    ) === 'supported'
  const steerCapability = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_STEER_DRAFT_RUNTIME_CAPABILITY
  )
  const subscribe = useCallback(
    (listener: () => void) => subscribeToStructuredAgentSessionPendingSends(sessionId, listener),
    [sessionId]
  )
  // Retain recorded echoes until history catches up, including while Activity disconnects the view.
  useNativeChatPaneLifetimeEffect(useCallback(() => subscribe(() => {}), [subscribe]))
  const pending = useSyncExternalStore(subscribe, () =>
    getStructuredAgentSessionPendingSends(sessionId)
  )
  const notice = useSyncExternalStore(subscribe, () =>
    getStructuredAgentSessionSendNotice(sessionId)
  )
  const held = useSyncExternalStore(subscribe, () => structuredAgentSessionSendsHeld(sessionId))

  useEffect(() => {
    noteStructuredAgentSessionFence(sessionId, fence)
  }, [fence, sessionId])

  useEffect(() => {
    settleStructuredAgentSessionSendsFromJournal(sessionId, submissions, queuedMessageIds, cursor)
  }, [cursor, pending, queuedMessageIds, sessionId, submissions])

  const recoverLegacy = historyLoaded && fence !== null
  // Why an event: once per open, from the first loaded history; later batches add nothing it needs.
  const recoverLegacyOutbox = useEffectEvent(() => {
    void recoverLegacyStructuredAgentSessionOutbox({
      sessionId,
      target,
      submissions,
      queuedMessageIds
    })
  })
  useEffect(() => {
    if (recoverLegacy) {
      recoverLegacyOutbox()
    }
  }, [recoverLegacy, sessionId, target])

  /** Whether the message was taken; 'queued' when it waits as a queued card, not a bubble. */
  const send = useCallback(
    (
      text: string,
      attachments: readonly StructuredAgentSessionAttachment[] = [],
      request?: StructuredAgentSessionSendRequest
    ): boolean | 'queued' => {
      if (!text.trim() && attachments.length === 0) {
        return false
      }
      if (request?.delivery === 'queue-if-active' && queue.capability !== 'supported') {
        return false
      }
      if (
        request?.delivery === 'immediate' &&
        (steerCapability !== 'supported' || structuredAgentSessionSendOut(sessionId))
      ) {
        return false
      }
      // The host can already be working before its busy snapshot reaches this client.
      const steerShortcut =
        request?.alternate === true &&
        request.delivery === undefined &&
        queue.followUpsQueue &&
        !queue.stopping &&
        steerCapability === 'supported'
      const requested =
        request?.delivery === 'immediate'
          ? undefined
          : (request?.delivery ??
            structuredAgentSessionQueueRequest(
              steerShortcut ? { ...queue, isWorking: true } : queue,
              request?.alternate
            ))
      const wire = structuredAgentSessionSendWire({
        requested,
        queueSupported: queue.capability === 'supported',
        targetSelection: request?.targetSelection,
        currentAgent: activeAgent
      })
      const queues =
        structuredAgentSessionSendDelivery({
          requested,
          targetAgent: request?.targetSelection?.agent,
          currentAgent: activeAgent
        }) === 'queue'
      const steers = structuredAgentSessionSendSteers(
        steerCapability === 'supported' &&
          (request?.delivery === 'immediate' || steerShortcut || isWorking),
        queues
      )
      const captured = sendSelection ? sendSelection() : { options: sendOptions?.() }
      if (captured === undefined) {
        return false
      }
      const sent = sendStructuredAgentSessionMessage({
        sessionId,
        target,
        onCreated: request?.onCreated,
        text,
        attachments,
        ...(request?.prepareAttachments ? { prepareAttachments: request.prepareAttachments } : {}),
        ...(steers ? { steer: true as const } : {}),
        ...(request?.callerKeepsText ? { callerKeepsText: request.callerKeepsText } : {}),
        ...(request?.replyCustody ? { replyCustody: request.replyCustody } : {}),
        ...(request?.usageLimitContinuationOfTurnItemId
          ? { usageLimitContinuationOfTurnItemId: request.usageLimitContinuationOfTurnItemId }
          : {}),
        ...wire,
        ...captured,
        ...(takesSkills && request?.skills?.length ? { skills: request.skills } : {}),
        ...(stopping ? { sentWhileStopping: true as const } : {})
      })
      if (!sent) {
        return false
      }
      if (request?.onSettled) {
        void sent.outcome.then(request.onSettled)
      }
      // The same projection that draws the transcript decides it.
      const admitted = getStructuredAgentSessionPendingSends(sessionId).filter(
        (entry) => entry.clientMessageId === sent.clientMessageId
      )
      return admitted.length > 0 &&
        pendingSendsOutsideQueuedCards(admitted, queuedMessageIds, isWorking).length === 0
        ? 'queued'
        : true
    },
    [
      activeAgent,
      isWorking,
      queue,
      queuedMessageIds,
      sendSelection,
      sendOptions,
      sessionId,
      steerCapability,
      stopping,
      takesSkills,
      target
    ]
  )

  return {
    pending,
    steerCapability,
    /** A write such as a /clear keeps every send out meanwhile. */
    held,
    /** Why the last message came back to the composer, until the next send. */
    error: notice,
    send,
    stopSends: () => stopStructuredAgentSessionSends(sessionId)
  }
}
