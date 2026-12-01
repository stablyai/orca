import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  armJustQueuedEnterState,
  createJustQueuedEnterMachineState,
  invalidateJustQueuedEnterState,
  reconcileJustQueuedEnterState,
  steerableJustQueuedMessageId,
  type JustQueuedEnterMachineState,
  type JustQueuedEnterSessionState
} from '../../../../../shared/native-chat/input/composer/native-chat-just-queued-enter-steer'
import type { StructuredAgentSessionPendingSend } from '../session/structured/delivery/structured-agent-session-pending-sends'
import type { StructuredAgentSessionQueuedMessagesController } from './use-structured-agent-session-queued-messages'

export type NativeChatJustQueuedEnterSteer = {
  beginSend: () => number
  arm: (messageId: string, generation: number) => void
  disarm: () => void
  trigger: () => boolean
}

export function useNativeChatJustQueuedEnterSteer({
  sessionId,
  chatActive,
  isWorking,
  stopping,
  steerHeld,
  pending,
  submissions,
  queuedMessages
}: {
  sessionId: string
  chatActive: boolean
  isWorking: boolean
  stopping: boolean
  steerHeld: boolean
  pending: readonly StructuredAgentSessionPendingSend[]
  submissions: readonly AgentJournalSubmission[]
  queuedMessages: StructuredAgentSessionQueuedMessagesController
}): {
  composer: NativeChatJustQueuedEnterSteer
  queuedMessages: StructuredAgentSessionQueuedMessagesController
} {
  const pendingQueuedIds = useMemo(() => {
    const submittedIds = new Set(submissions.map((submission) => submission.clientMessageId))
    return new Set(
      pending
        .filter(
          (entry) =>
            entry.delivery === 'queue-if-active' &&
            (entry.phase === 'sending' || entry.phase === 'recorded') &&
            !submittedIds.has(entry.clientMessageId)
        )
        .map((entry) => entry.clientMessageId)
    )
  }, [pending, submissions])

  const sessionState = useMemo<JustQueuedEnterSessionState>(
    () => ({
      sessionId,
      chatActive,
      queueCapable: queuedMessages.queueCapable === true,
      isWorking,
      stopping,
      steerHeld,
      editingMessageId: queuedMessages.editor?.messageId,
      queuePending: queuedMessages.queuePending !== null,
      reorderPending: queuedMessages.reorder?.pending === true,
      cards: queuedMessages.cards,
      pendingQueuedIds,
      isMessageActionInFlight: (messageId) => queuedMessages.pending(messageId) !== null
    }),
    [chatActive, isWorking, pendingQueuedIds, queuedMessages, sessionId, steerHeld, stopping]
  )

  const machineRef = useRef<JustQueuedEnterMachineState>(
    createJustQueuedEnterMachineState(sessionId)
  )
  const latestRef = useRef<{
    state: JustQueuedEnterSessionState
    steer: (messageId: string) => Promise<void>
  }>({ state: sessionState, steer: queuedMessages.steer })

  useLayoutEffect(() => {
    latestRef.current = { state: sessionState, steer: queuedMessages.steer }
    machineRef.current = reconcileJustQueuedEnterState(machineRef.current, sessionState)
  }, [queuedMessages.steer, sessionState])

  const beginSend = useCallback((): number => {
    machineRef.current = invalidateJustQueuedEnterState(machineRef.current)
    return machineRef.current.generation
  }, [])

  const arm = useCallback((messageId: string, generation: number): void => {
    machineRef.current = armJustQueuedEnterState(
      machineRef.current,
      messageId,
      generation,
      latestRef.current.state
    )
  }, [])

  const disarm = useCallback((): void => {
    machineRef.current = invalidateJustQueuedEnterState(machineRef.current)
  }, [])

  const trigger = useCallback((): boolean => {
    const { state, steer } = latestRef.current
    const reconciled = reconcileJustQueuedEnterState(machineRef.current, state)
    machineRef.current = reconciled
    const messageId = steerableJustQueuedMessageId(reconciled, state)
    if (!messageId) {
      return false
    }
    machineRef.current = invalidateJustQueuedEnterState(machineRef.current)
    void steer(messageId)
    return true
  }, [])

  const composer = useMemo<NativeChatJustQueuedEnterSteer>(
    () => ({ beginSend, arm, disarm, trigger }),
    [arm, beginSend, disarm, trigger]
  )

  const wrappedQueuedMessages = useMemo<StructuredAgentSessionQueuedMessagesController>(() => {
    const disarmBefore =
      <TArgs extends unknown[], TReturn>(fn: (...fnArgs: TArgs) => TReturn) =>
      (...fnArgs: TArgs): TReturn => {
        disarm()
        return fn(...fnArgs)
      }
    const { clear, edit, remove, reorder, resume, steer, steerHead } = queuedMessages
    return {
      ...queuedMessages,
      steer: disarmBefore(steer),
      remove: disarmBefore(remove),
      edit: disarmBefore(edit),
      clear: disarmBefore(clear),
      resume: disarmBefore(resume),
      ...(steerHead ? { steerHead: disarmBefore(steerHead) } : {}),
      ...(reorder ? { reorder: { ...reorder, move: disarmBefore(reorder.move) } } : {})
    }
  }, [disarm, queuedMessages])

  return { composer, queuedMessages: wrappedQueuedMessages }
}
