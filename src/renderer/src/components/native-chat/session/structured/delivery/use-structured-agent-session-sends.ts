import type {
  StructuredAgentSessionSendControl,
  StructuredAgentSessionAttachment
} from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionSendWire } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-delivery'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY } from '../../../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { chatTimerStore } from '@/lib/agent-session/messaging/structured-delivery/delayed-chat-storage'
import {
  restoreChatTimers,
  scheduleChatSend
} from '@/lib/agent-session/messaging/structured-delivery/delayed-chat-sends'
import type { StructuredAgentSessionSendRequest } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-send-slot'
import { useCallback, useEffect, useEffectEvent, useMemo, useSyncExternalStore } from 'react'
import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import type { AgentJournalCursor } from '../../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalSubmission } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  structuredAgentSessionQueueRequest,
  type StructuredAgentSessionQueueDelivery
} from '../../../queue/structured-agent-session-queue-request'
import {
  sendStructuredAgentSessionMessage,
  settleStructuredAgentSessionSendsFromJournal,
  stopStructuredAgentSessionSends
} from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import {
  chatSendTimers,
  getStructuredAgentSessionPendingSends,
  getStructuredAgentSessionSendNotice,
  structuredAgentSessionSendsHeld,
  subscribeToStructuredAgentSessionPendingSends
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import { noteStructuredAgentSessionFence } from '@/lib/agent-session/messaging/structured-agent-session-send-attempt'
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
  /** The list those ids came from; its identity changes with each host publication. */
  queuedMessages?: readonly AgentSessionQueuedMessage[] | null
  queue: StructuredAgentSessionQueueDelivery
  /** The chat's history has loaded, so its rows and cards can answer for a legacy copy. */
  historyLoaded: boolean
  /** Whether a new send that asks to be queued waits as a card. */
  isWorking?: boolean
  /** The chat reads Stopping: a send made now is drawn after the turn being stopped. */
  stopping?: boolean
  /** The composer's model and effort each send carries; undefined to a host that takes none. */
  sendSelection?: () => Pick<
    StructuredAgentSessionSendControl,
    'options' | 'selection' | 'optionsAgent'
  >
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
    queuedMessages,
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
  const subscribe = useCallback(
    (listener: () => void) => subscribeToStructuredAgentSessionPendingSends(sessionId, listener),
    [sessionId]
  )
  // Retain recorded echoes until history catches up, including while Activity disconnects the view.
  useNativeChatPaneLifetimeEffect(useCallback(() => subscribe(() => {}), [subscribe]))
  const pending = useSyncExternalStore(subscribe, () =>
    getStructuredAgentSessionPendingSends(sessionId)
  )
  const profile = useAppStoreKey('activeOrcaProfileId')
  const hostId = target.kind === 'local' ? null : target.environmentId
  const timerStore = useMemo(
    () =>
      chatTimerStore(
        profile,
        hostId === null ? { kind: 'local' } : { kind: 'environment', environmentId: hostId },
        sessionId,
        () => useAppStore.getState().activeOrcaProfileId === profile
      ),
    [hostId, profile, sessionId]
  )
  const rows = useSyncExternalStore(subscribe, () => chatSendTimers(sessionId))
  const timers = useMemo(
    () => rows.filter((row) => row.scope === timerStore.scope),
    [rows, timerStore]
  )
  const notice = useSyncExternalStore(subscribe, () =>
    getStructuredAgentSessionSendNotice(sessionId)
  )
  const held = useSyncExternalStore(subscribe, () => structuredAgentSessionSendsHeld(sessionId))

  useEffect(() => {
    noteStructuredAgentSessionFence(sessionId, fence)
  }, [fence, sessionId])

  useEffect(() => {
    settleStructuredAgentSessionSendsFromJournal(
      sessionId,
      submissions,
      queuedMessageIds,
      cursor,
      queuedMessages
    )
  }, [cursor, pending, queuedMessageIds, queuedMessages, sessionId, submissions])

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

  const recover = historyLoaded && queue.capability === 'supported'
  useEffect(() => {
    if (!recover) {
      return
    }
    let active = true
    const runtime: RuntimeClientTarget =
      hostId === null ? { kind: 'local' } : { kind: 'environment', environmentId: hostId }
    const refresh = () => void restoreChatTimers(sessionId, runtime, timerStore, () => active)
    const stop = timerStore.subscribe?.(refresh)
    refresh()
    return () => {
      active = false
      stop?.()
    }
  }, [hostId, sessionId, recover, timerStore])

  const capture = useCallback(
    (
      text: string,
      attachments: readonly StructuredAgentSessionAttachment[] = [],
      request?: StructuredAgentSessionSendRequest
    ) => {
      const wire = structuredAgentSessionSendWire({
        requested: structuredAgentSessionQueueRequest(queue, request?.alternate),
        queueSupported: queue.capability === 'supported',
        targetSelection: request?.targetSelection,
        currentAgent: activeAgent
      })
      const captured = sendSelection?.() ?? { options: sendOptions?.() }
      return {
        sessionId,
        target,
        onCreated: request?.onCreated,
        text,
        attachments,
        ...(request?.prepareAttachments ? { prepareAttachments: request.prepareAttachments } : {}),
        ...(request?.callerKeepsText ? { callerKeepsText: request.callerKeepsText } : {}),
        ...(request?.replyCustody ? { replyCustody: request.replyCustody } : {}),
        ...(request?.usageLimitContinuationOfTurnItemId
          ? { usageLimitContinuationOfTurnItemId: request.usageLimitContinuationOfTurnItemId }
          : {}),
        ...wire,
        ...captured,
        ...(takesSkills && request?.skills?.length ? { skills: request.skills } : {}),
        ...(stopping ? { sentWhileStopping: true as const } : {})
      }
    },
    [activeAgent, queue, sendSelection, sendOptions, sessionId, stopping, takesSkills, target]
  )

  const schedule = useCallback(
    async (...args: Parameters<typeof capture>) => {
      const delay = args[2]?.delay
      if (!delay || stopping || delay.target.agent !== activeAgent || !recover) {
        return false
      }
      const input = capture(...args)
      const saved = await scheduleChatSend(
        { ...input, delayed: delay.target },
        delay.ms,
        timerStore
      )
      return !!saved
    },
    [activeAgent, capture, recover, stopping, timerStore]
  )

  /** Whether the message was taken; 'queued' when it waits as a queued card, not a bubble. */
  const send = useCallback(
    (...args: Parameters<typeof capture>): boolean | 'queued' => {
      const [text, attachments = [], request] = args
      if (request?.delay || (!text.trim() && attachments.length === 0)) {
        return false
      }
      const input = capture(...args)
      const sent = sendStructuredAgentSessionMessage(input)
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
    [capture, isWorking, queuedMessageIds, sessionId]
  )

  return {
    pending,
    timers,
    /** A write such as a /clear keeps every send out meanwhile. */
    held,
    /** Why the last message came back to the composer, until the next send. */
    error: notice,
    send,
    schedule,
    stopSends: () => stopStructuredAgentSessionSends(sessionId)
  }
}
