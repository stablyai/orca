import { runWithFinally } from '@/lib/run-with-finally'
import { useStructuredAgentSessionQueuedReorder } from './use-structured-agent-session-queued-reorder'
// Host owns durable queued drafts; this pane routes card/header actions and holds only open-edit typing.

import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useNativeChatOrcaStopView } from '../messages/notices/native-chat-orca-stop-context'
import { useUsageLimitContinueClock } from '../usage/use-usage-limit-continue-clock'
import { useNativeChatViewGuard } from '../pane/ownership/native-chat-view-memory'
import { toast } from 'sonner'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { mapSettledWithConcurrency } from '../../../../../shared/concurrency/map-with-concurrency'
import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuedMessageDeleteResult,
  AgentSessionQueuedMessagesResumeResult,
  AgentSessionQueuePause
} from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { useStructuredAgentSessionQueuedEdit } from './editing/use-structured-agent-session-queued-edit'
import type { QueuedEditTransport } from './editing/native-chat-queued-edit-session'
import type { StructuredAgentSessionPendingSend } from '../session/structured/delivery/structured-agent-session-pending-sends'
import {
  headSteerableQueuedMessageCard,
  projectQueuedMessageCards
} from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { useStructuredAgentSessionWaitingAgentMail } from './use-structured-agent-session-waiting-agent-mail'
import {
  alreadySentQueuedMessageNotice,
  deleteQueuedMessageCard,
  pendingQueueSendsOnTheirWay,
  sendQueuedMessageCard,
  sendingQueuedMessageCards
} from './structured-agent-session-sending-queued-cards'
import type {
  AdmitStructuredAgentSessionAction,
  CaptureStructuredAgentSessionPresentation,
  StructuredAgentSessionMutate
} from '../session/structured/writes/use-structured-agent-session-mutate'
import { createQueueBatchCardSource } from '../../../../../shared/agent-session/view/structured-agent-session-queue-batch'
import { useStructuredAgentSessionQueueBatch } from './use-structured-agent-session-queue-actions'

type QueueController = ReturnType<typeof useStructuredAgentSessionQueuedMessages>
type OptionalQueueControls = 'reorder' | 'steerInterrupts' | 'sendAll'
export type StructuredAgentSessionQueuedMessagesController = Omit<
  QueueController,
  OptionalQueueControls | 'pause'
> &
  Partial<Pick<QueueController, OptionalQueueControls>> & { pause: { reason: string } | null }

export type QueuedMessagesPendingAction = 'send' | 'delete' | 'resume' | 'clear' | 'sendAll'

const NO_SENDS: readonly StructuredAgentSessionPendingSend[] = []
const CLEAR_DELETE_CONCURRENCY = 8
/** Held by Resume and Clear all, so each refuses the other; message ids never contain NUL. */
const QUEUE_KEY = '\u0000queue'

const NONE_IN_FLIGHT: ReadonlyMap<string, QueuedMessagesPendingAction> = new Map()

/** A usage limit's known reset is ahead, so the host refuses Send, Send all and Resume. */
export function useUsageLimitHoldsQueue(): boolean {
  const { usageLimitContinueAt } = useNativeChatOrcaStopView()
  const passed = useUsageLimitContinueClock(usageLimitContinueAt)
  return usageLimitContinueAt !== undefined && !passed
}

export function useStructuredAgentSessionQueuedMessages(args: {
  /** Host advertises `agent-session.queued-messages.v2` and the transport has a fence. */
  enabled: boolean
  batchCurrent?: boolean
  queuedMessages: readonly AgentSessionQueuedMessage[] | null
  queuePause: AgentSessionQueuePause | null
  submissions: readonly AgentJournalSubmission[]
  hasPendingPrompt: boolean
  /** A turn is running, whoever started it, or the queue is about to send its next card. */
  isWorking: boolean
  /** The chat's current agent, used to tag cards that switch to another agent. */
  chatAgent?: string
  steerInterrupts: boolean
  stopping: boolean
  /** The pane draws a transcript, where other agents' waiting mail is drawn. */
  transcriptShown: boolean
  /** This pane's sends without a host record yet show as sending cards. */
  sending?: readonly StructuredAgentSessionPendingSend[]
  composerScopeKey: string | undefined
  mutate: StructuredAgentSessionMutate
  admit: AdmitStructuredAgentSessionAction
  capturePresentation: CaptureStructuredAgentSessionPresentation
  editTransport: QueuedEditTransport
}) {
  const { composerScopeKey, enabled, hasPendingPrompt, mutate, submissions } = args
  const { admit, capturePresentation, isWorking, queuePause } = args
  const { sessionId } = args.editTransport
  const queueSource = useMemo(() => createQueueBatchCardSource(), [])
  const queuedMessages = queueSource(args.queuedMessages)
  const queuePaused = queuePause !== null
  const sending = args.sending ?? NO_SENDS

  const allCards = useMemo(
    () => [
      ...projectQueuedMessageCards(queuedMessages, submissions, {
        // A command or cross-agent card offers no send while the agent works.
        agentWorking: isWorking,
        chatAgent: args.chatAgent,
        queuePaused,
        steersInTranscript: true
      }),
      ...sendingQueuedMessageCards(
        pendingQueueSendsOnTheirWay(
          sending,
          (queuedMessages ?? []).map((message) => message.messageId),
          isWorking,
          submissions
        )
      )
    ],
    [args.chatAgent, isWorking, sending, queuePaused, queuedMessages, submissions]
  )
  const editing = useStructuredAgentSessionQueuedEdit({
    transport: args.editTransport,
    messages: queuedMessages,
    cards: allCards,
    submissions,
    composerScopeKey,
    promptOpen: hasPendingPrompt
  })
  const editingMessageId = editing.editor?.messageId
  const mail = useStructuredAgentSessionWaitingAgentMail({
    queuedMessages,
    submissions,
    queuePause,
    allCards,
    editingMessageId,
    editCapable: editing.capable,
    transcriptShown: args.transcriptShown
  })
  const { cards, pause } = mail
  const reordered = useStructuredAgentSessionQueuedReorder(
    cards,
    allCards,
    args.editTransport,
    capturePresentation
  )
  // Send now and Delete look up any message the host holds, waiting agent mail included.
  const heldRef = useRef(allCards)
  const queuedMessagesRef = useRef(queuedMessages)
  useEffect(() => {
    heldRef.current = allCards
    queuedMessagesRef.current = queuedMessages
  }, [allCards, queuedMessages])

  // Kept with the chat tab: a view released mid-request returns still excluding what that request holds.
  // Read synchronously, so same-frame double clicks and chords are refused before disabled state renders.
  const [inFlight, setInFlight, readInFlight] = useNativeChatViewGuard(
    'queue-in-flight',
    NONE_IN_FLIGHT
  )
  const run = useCallback(
    async <T>(
      keys: readonly string[],
      pending: QueuedMessagesPendingAction,
      action: () => Promise<T>
    ): Promise<T | false> => {
      const held = readInFlight()
      if (keys.some((key) => held.has(key))) {
        return false
      }
      setInFlight((current) => new Map([...current, ...keys.map((key) => [key, pending] as const)]))
      return await runWithFinally(action, () => {
        const completed = new Set(keys)
        setInFlight((current) => {
          const next = new Map([...current].filter(([key]) => !completed.has(key)))
          return next.size === 0 ? NONE_IN_FLIGHT : next
        })
      })
    },
    [readInFlight, setInFlight]
  )

  const cardAction = useCallback(
    (messageId: string, isCurrent: () => boolean) => ({
      sessionId,
      messageId,
      cards: heldRef.current,
      queuedMessages: queuedMessagesRef.current,
      isCurrent,
      mutate: admit()?.mutate ?? null
    }),
    [admit, sessionId]
  )
  const steer = useCallback(
    async (messageId: string): Promise<void> => {
      const isCurrent = capturePresentation()
      await run([messageId], 'send', () => sendQueuedMessageCard(cardAction(messageId, isCurrent)))
    },
    [capturePresentation, cardAction, run]
  )
  const remove = useCallback(
    async (messageId: string): Promise<void> => {
      const isCurrent = capturePresentation()
      await run([messageId], 'delete', () =>
        deleteQueuedMessageCard(cardAction(messageId, isCurrent))
      )
    },
    [capturePresentation, cardAction, run]
  )

  // The host's whole queue, in the order a pending drag will leave it: its head is what the shortcut sends.
  const steerOrder = reordered.held
  const mailLeads = steerOrder[0] !== undefined && mail.waitingIds.has(steerOrder[0].messageId)
  const steerHead = useCallback((): boolean => {
    if (!enabled) {
      return false
    }
    const head = headSteerableQueuedMessageCard(steerOrder)
    if (!head || editingMessageId === head.messageId || readInFlight().has(head.messageId)) {
      return false
    }
    void steer(head.messageId)
    return true
  }, [editingMessageId, enabled, readInFlight, steerOrder, steer])
  const steerableHead = enabled ? headSteerableQueuedMessageCard(steerOrder) : null
  // The same checks as the press, read from rendered state, so the composer never offers a dead steer.
  const headSteers =
    steerableHead !== null &&
    editingMessageId !== steerableHead.messageId &&
    !inFlight.has(steerableHead.messageId)

  const resume = useCallback(
    (): Promise<boolean> =>
      run([QUEUE_KEY], 'resume', async () => {
        const result = await mutate<AgentSessionQueuedMessagesResumeResult>(
          'agentSession.queuedMessagesResume',
          'agentSession.queuedMessagesResume',
          {}
        )
        return result?.resumed === true
      }),
    [mutate, run]
  )

  const pending = useCallback(
    (messageId: string): QueuedMessagesPendingAction | null => inFlight.get(messageId) ?? null,
    [inFlight]
  )

  const clearCapable = !allCards.some(
    (card) => card.hold === 'sending' || inFlight.has(card.messageId)
  )
  const queuePending = inFlight.get(QUEUE_KEY) ?? null
  const sendAll = useStructuredAgentSessionQueueBatch(args, {
    cards,
    reordered,
    editing: editingMessageId !== undefined,
    busy: !clearCapable || queuePending !== null,
    run: useCallback(
      (messageIds, action) =>
        readInFlight().size === 0
          ? run([QUEUE_KEY, ...messageIds], 'sendAll', action)
          : Promise.resolve(false),
      [readInFlight, run]
    )
  })
  const clear = useCallback(async (): Promise<boolean> => {
    // Only what the queue shows: agent mail waiting in the transcript keeps its own Delete.
    const messageIds = cards.filter((card) => card.hold !== 'sending').map((card) => card.messageId)
    if (!clearCapable || messageIds.length === 0) {
      return false
    }
    const isCurrent = capturePresentation()
    // Refused while any of these cards is in flight; each shows busy until the whole Clear settles.
    return run([QUEUE_KEY, ...messageIds], 'clear', async () => {
      const action = admit()
      if (!action) {
        return false
      }
      const results = await mapSettledWithConcurrency(
        messageIds,
        CLEAR_DELETE_CONCURRENCY,
        (messageId) =>
          action.write<AgentSessionQueuedMessageDeleteResult>(
            'agentSession.queuedMessageDelete',
            'agentSession.queuedMessageDelete',
            { messageId }
          )
      )
      const dispatched = results.some(
        (result) =>
          result.status === 'fulfilled' &&
          result.value.kind === 'done' &&
          !result.value.value.deleted &&
          result.value.value.disposition === 'dispatched'
      )
      const failure = results.find(
        (result) => result.status === 'fulfilled' && result.value.kind === 'not-done'
      )
      if (isCurrent() && failure?.status === 'fulfilled' && failure.value.kind === 'not-done') {
        toast.error(failure.value.notice)
      }
      if (isCurrent() && dispatched) {
        alreadySentQueuedMessageNotice()
      }
      return (
        !dispatched &&
        results.every((result) => result.status === 'fulfilled' && result.value.kind === 'done')
      )
    })
  }, [admit, capturePresentation, cards, clearCapable, run])

  return {
    cards: reordered.cards,
    reorder: reordered.reorder,
    queueCapable: enabled,
    clearCapable,
    pause,
    resume,
    clear,
    sendAll,
    queuePending,
    pending,
    steer,
    remove,
    edit: editing.begin,
    editCapable: editing.capable,
    editor: editing.editor,
    steerHead: headSteers ? steerHead : undefined,
    isWorking,
    steerInterrupts: args.steerInterrupts,
    holds: mail.holds,
    stopping: args.stopping,
    agentMail: mail.agentMail,
    agentMailEditable: mail.agentMailEditable,
    mailLeads
  }
}
