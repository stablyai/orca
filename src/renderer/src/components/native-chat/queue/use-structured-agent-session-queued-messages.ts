import { runWithFinally } from '@/lib/run-with-finally'
import { useStructuredAgentSessionQueuedReorder } from './use-structured-agent-session-queued-reorder'
// Host owns durable queued drafts; this pane routes card/header actions and holds only open-edit typing.

import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useNativeChatViewGuard } from '../pane/ownership/native-chat-view-memory'
import { toast } from 'sonner'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { mapSettledWithConcurrency } from '../../../../../shared/concurrency/map-with-concurrency'
import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuePause
} from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { useStructuredAgentSessionQueuedEdit } from './editing/use-structured-agent-session-queued-edit'
import type { QueuedEditTransport } from './editing/native-chat-queued-edit-session'
import type { StructuredAgentSessionPendingSend } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import {
  headSendableQueuedMessageCard,
  projectQueuedMessageCards
} from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { useStructuredAgentSessionWaitingAgentMail } from './use-structured-agent-session-waiting-agent-mail'
import {
  alreadySentQueuedMessageNotice,
  deleteQueuedMessageCard,
  pendingQueueSendsOnTheirWay,
  queuedCommandStop,
  sendQueuedMessageCard,
  sendingQueuedMessageCards
} from './structured-agent-session-sending-queued-cards'
import type {
  AdmitStructuredAgentSessionAction,
  CaptureStructuredAgentSessionPresentation,
  StructuredAgentSessionMutate
} from '../session/structured/writes/use-structured-agent-session-mutate'
import { createQueueBatchCardSource } from '../../../../../shared/agent-session/view/structured-agent-session-queue-batch'
import { clearAllTakes } from '#shared/native-chat/input/queued-messages/queued-message-edit'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useStructuredAgentSessionQueueBatch } from './use-structured-agent-session-queue-actions'

type QueueController = ReturnType<typeof useStructuredAgentSessionQueuedMessages>
type OptionalQueueControls =
  | 'reorder'
  | 'editNewest'
  | 'steerInterrupts'
  | 'mailSteerInterrupts'
  | 'idleQueue'
  | 'sendAll'
  | 'interruptWith'
  | 'executionHostId'
export type StructuredAgentSessionQueuedMessagesController = Omit<
  QueueController,
  OptionalQueueControls | 'held' | 'pause'
> &
  Partial<Pick<QueueController, OptionalQueueControls | 'held'>> & {
    pause: { reason: string } | null
  }

export type QueuedMessagesPendingAction =
  | 'send'
  | 'interrupt'
  | 'delete'
  | 'resume'
  | 'clear'
  | 'sendAll'

const NO_SENDS: readonly StructuredAgentSessionPendingSend[] = []
const CLEAR_DELETE_CONCURRENCY = 8
/** Held by Resume and Clear all, so each refuses the other; message ids never contain NUL. */
const QUEUE_KEY = '\u0000queue'

const NONE_IN_FLIGHT: ReadonlyMap<string, QueuedMessagesPendingAction> = new Map()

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
  /** A new send waits, also behind a switch that background tasks hold. */
  sendsWait: boolean
  commandStopFence?: number | null
  /** The running turn, which Send all may join once the host takes it. */
  turnId?: string | null
  queueSendsNext?: boolean
  /** The chat's current agent, used to tag cards that switch to another agent. */
  chatAgent?: string
  nextWhileMonitoring?: string | null
  steerInterrupts: boolean
  /** The turn a person can end now to have a message go next. */
  interruptableTurnId?: string | null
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
  const { admit, capturePresentation, isWorking, queuePause, steerInterrupts } = args
  const {
    chatAgent,
    enabled,
    interruptableTurnId,
    mutate,
    nextWhileMonitoring,
    sending = NO_SENDS,
    submissions
  } = args
  const {
    sessionId,
    sendFingerprintCapable = false,
    deleteFingerprintCapable = false
  } = args.editTransport
  const queueSource = useMemo(() => createQueueBatchCardSource(), [])
  const queuedMessages = queueSource(args.queuedMessages)
  const queuePaused = queuePause !== null
  const cardSends = args.sendsWait ? sending : NO_SENDS

  const allCards = useMemo(
    () => [
      ...projectQueuedMessageCards(queuedMessages, submissions, {
        // A command or cross-agent card offers no send while the agent works.
        agentWorking: isWorking,
        chatAgent,
        nextWhileMonitoring,
        queuePaused,
        steersInTranscript: true
      }),
      ...sendingQueuedMessageCards(
        pendingQueueSendsOnTheirWay(
          cardSends,
          (queuedMessages ?? []).map((message) => message.messageId),
          submissions
        ),
        chatAgent
      )
    ],
    [chatAgent, nextWhileMonitoring, isWorking, cardSends, queuePaused, queuedMessages, submissions]
  )
  // Send now and Delete look up any message the host holds, waiting agent mail included.
  const latestRef = useRef({ allCards, queuedMessages, sending })
  useEffect(() => {
    latestRef.current = { allCards, queuedMessages, sending }
  }, [allCards, queuedMessages, sending])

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
      cards: latestRef.current.allCards,
      queuedMessages: latestRef.current.queuedMessages,
      sending: latestRef.current.sending,
      sendFingerprintCapable,
      isCurrent,
      mutate: admit()?.mutate ?? null
    }),
    [admit, sendFingerprintCapable, sessionId]
  )
  const steer = useCallback(
    async (messageId: string): Promise<void> => {
      const isCurrent = capturePresentation()
      await run([messageId], 'send', () => sendQueuedMessageCard(cardAction(messageId, isCurrent)))
    },
    [capturePresentation, cardAction, run]
  )
  const interruptWith = useCallback(
    async (messageId: string): Promise<void> => {
      const isCurrent = capturePresentation()
      // Fixed at the press: a later turn is not the one the person chose to end.
      const interruptTurnId = interruptableTurnId ?? undefined
      await run([messageId], 'interrupt', () =>
        sendQueuedMessageCard({ ...cardAction(messageId, isCurrent), interruptTurnId })
      )
    },
    [capturePresentation, cardAction, interruptableTurnId, run]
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
  const admitRemove = useCallback(
    (messageId: string) => {
      const action = cardAction(messageId, capturePresentation())
      return (expectedBodyFingerprint?: string) =>
        deleteQueuedMessageCard({
          ...action,
          ...(deleteFingerprintCapable && expectedBodyFingerprint
            ? { expectedBodyFingerprint }
            : {})
        })
    },
    [capturePresentation, cardAction, deleteFingerprintCapable]
  )

  const editing = useStructuredAgentSessionQueuedEdit({
    transport: args.editTransport,
    messages: queuedMessages,
    cards: allCards,
    submissions,
    composerScopeKey: args.composerScopeKey,
    promptOpen: args.hasPendingPrompt,
    remove,
    admitRemove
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
  const reordered = useStructuredAgentSessionQueuedReorder(
    mail.cards,
    allCards,
    args.editTransport,
    capturePresentation
  )

  // The host's whole queue, in the order a pending drag will leave it: its head is what the shortcut sends.
  const order = reordered.held
  const head = enabled ? headSendableQueuedMessageCard(order, isWorking, steerInterrupts) : null
  const steerHead = useCallback((): boolean => {
    if (!head || editingMessageId === head.messageId || readInFlight().has(head.messageId)) {
      return false
    }
    void steer(head.messageId)
    return true
  }, [editingMessageId, head, readInFlight, steer])
  // The same checks as the press, read from rendered state, so the composer never offers a dead steer.
  const headSteers =
    head !== null && editingMessageId !== head.messageId && !inFlight.has(head.messageId)

  const { begin: edit, capable: editCapable, editor } = editing
  const editAcquiring = editor?.acquiring
  /** Up in an empty composer edits the person's newest editable card; false leaves the key to prompt history. */
  const editNewest = useCallback((): boolean => {
    if (editAcquiring !== undefined) {
      // A repeated Up lands here until the editor can take focus.
      return editAcquiring
    }
    const newest = editCapable
      ? reordered.cards.findLast((card) => !card.notEditable && !card.from)
      : undefined
    if (!newest) {
      return false
    }
    // One still settling takes the key without opening an older message in its place.
    const busy = readInFlight()
    if (
      newest.hold !== 'sending' &&
      !busy.has(newest.messageId) &&
      busy.get(QUEUE_KEY) !== 'sendAll'
    ) {
      void edit(newest.messageId)
    }
    return true
  }, [edit, editAcquiring, editCapable, readInFlight, reordered.cards])

  const resume = useCallback(
    (): Promise<boolean> =>
      run([QUEUE_KEY], 'resume', async () => {
        const result = await mutate(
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
    cards: mail.cards,
    reordered,
    editing: editingMessageId !== undefined,
    busy: !clearCapable || queuePending !== null,
    stableMessages: queuedMessages,
    run: useCallback(
      (messageIds, action) =>
        readInFlight().size === 0
          ? run([QUEUE_KEY, ...messageIds], 'sendAll', action)
          : Promise.resolve(false),
      [readInFlight, run]
    )
  })
  const clear = useCallback(async (): Promise<boolean> => {
    const messageIds = mail.cards.filter(clearAllTakes).map((card) => card.messageId)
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
          action.write('agentSession.queuedMessageDelete', 'agentSession.queuedMessageDelete', {
            messageId
          })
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
  }, [admit, capturePresentation, mail.cards, clearCapable, run])

  return {
    ...reordered,
    ...queuedCommandStop(args, mail.cards, run),
    executionHostId: getRuntimeTargetHostId(args.editTransport.target),
    queueCapable: enabled,
    clearCapable,
    pause: mail.pause,
    resume,
    clear,
    sendAll,
    queuePending,
    pending,
    steer,
    interruptWith: interruptableTurnId ? interruptWith : undefined,
    remove,
    edit,
    editNewest,
    editCapable,
    editor,
    steerHead: headSteers ? steerHead : undefined,
    isWorking,
    steerInterrupts,
    mailSteerInterrupts: steerInterrupts || args.chatAgent === 'hermes',
    holds: mail.holds,
    stopping: args.stopping,
    agentMail: mail.agentMail,
    idleQueue: enabled && !isWorking && !args.hasPendingPrompt ? queuedMessages : null,
    agentMailEditable: mail.agentMailEditable,
    mailLeads: order[0] !== undefined && mail.waitingIds.has(order[0].messageId)
  }
}
