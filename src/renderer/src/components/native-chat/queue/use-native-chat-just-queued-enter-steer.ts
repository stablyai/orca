import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  armJustQueuedEnterTarget,
  reconcileJustQueuedEnterTarget,
  steerableJustQueuedMessageId,
  type JustQueuedEnterSessionState,
  type JustQueuedEnterTarget
} from '../../../../../shared/native-chat/input/composer/native-chat-just-queued-enter-steer'
import type { StructuredAgentSessionPendingSend } from '../session/structured/delivery/structured-agent-session-pending-sends'
import type { StructuredAgentSessionQueuedMessagesController } from './use-structured-agent-session-queued-messages'

export type NativeChatJustQueuedEnterSteer = {
  arm: (messageId: string) => void
  disarm: () => void
  trigger: () => boolean
}

export function useNativeChatJustQueuedEnterSteer(args: {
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
  const {
    chatActive,
    isWorking,
    pending,
    queuedMessages,
    sessionId,
    steerHeld,
    stopping,
    submissions
  } = args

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

  const targetRef = useRef<JustQueuedEnterTarget | null>(null)
  const latestRef = useRef<{
    state: JustQueuedEnterSessionState
    steerMessage: ((messageId: string) => boolean) | undefined
  }>({
    state: sessionState,
    steerMessage: queuedMessages.steerMessage
  })

  useLayoutEffect(() => {
    latestRef.current = {
      state: sessionState,
      steerMessage: queuedMessages.steerMessage
    }
    targetRef.current = reconcileJustQueuedEnterTarget(targetRef.current, sessionState)
  }, [queuedMessages.steerMessage, sessionState])

  const arm = useCallback((messageId: string): void => {
    targetRef.current = armJustQueuedEnterTarget(messageId, latestRef.current.state)
  }, [])

  const disarm = useCallback((): void => {
    targetRef.current = null
  }, [])

  const trigger = useCallback((): boolean => {
    const { state, steerMessage } = latestRef.current
    const reconciled = reconcileJustQueuedEnterTarget(targetRef.current, state)
    targetRef.current = reconciled
    const messageId = steerableJustQueuedMessageId(reconciled, state)
    if (!messageId || !steerMessage) {
      return false
    }
    const steered = steerMessage(messageId)
    if (steered) {
      targetRef.current = null
    }
    return steered
  }, [])

  const composer = useMemo<NativeChatJustQueuedEnterSteer>(
    () => ({ arm, disarm, trigger }),
    [arm, disarm, trigger]
  )

  const wrappedQueuedMessages = useMemo<StructuredAgentSessionQueuedMessagesController>(() => {
    const { clear, edit, remove, reorder, resume, steer, steerHead } = queuedMessages
    return {
      ...queuedMessages,
      steer: (messageId) => {
        disarm()
        return steer(messageId)
      },
      remove: (messageId) => {
        disarm()
        return remove(messageId)
      },
      edit: (messageId) => {
        disarm()
        return edit(messageId)
      },
      ...(clear
        ? {
            clear: () => {
              disarm()
              return clear()
            }
          }
        : {}),
      ...(resume
        ? {
            resume: () => {
              disarm()
              return resume()
            }
          }
        : {}),
      ...(steerHead
        ? {
            steerHead: () => {
              disarm()
              return steerHead()
            }
          }
        : {}),
      ...(reorder
        ? {
            reorder: {
              ...reorder,
              move: (messageId, anchor) => {
                disarm()
                return reorder.move(messageId, anchor)
              }
            }
          }
        : {})
    }
  }, [disarm, queuedMessages])

  return { composer, queuedMessages: wrappedQueuedMessages }
}
