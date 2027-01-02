import type { DragReorderMove } from '../../../../components/reorder/drag-reorder-positions'
import { useHostUpdateToast } from '../../../../host-update-notice/HostUpdateNotice'
import {
  queuedAlreadySentMessage,
  useMobileQueuedMessageComposerActions
} from './use-mobile-queued-message-composer-actions'
import { useCallback, useMemo } from 'react'
import { translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileTuiAgentLabels } from '../../../../agents/use-mobile-tui-agent-label'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { mapSettledWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuePause
} from '#shared/agent-session/requests/agent-session-queued-message-wire'
import {
  heldQueuedMessageIds,
  queuedMessagesQueuePause
} from '#shared/agent-session/view/structured-agent-session-queued-cards'
import { createWaitingAgentMailRows } from '#shared/agent-session/view/structured-agent-session-waiting-agent-mail'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  createStatedFailureFacts,
  mobileQueuedMessageCards,
  mobileSendingQueuedMessageCards,
  type MobileQueuedMessageCard,
  type MobileQueueingSend
} from './mobile-structured-queued-message-cards'
import {
  useMobileQueuedBatch,
  type MobileQueuedBatchTurn,
  type MobileStructuredAgentMutate
} from '../../agent-session/use-mobile-structured-agent-mutation'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useMobileStructuredQueuedEdit } from './use-mobile-structured-queued-edit'
import { useQueuedCommandStop, type CommandStopSource } from './use-mobile-queued-command-stop'
import { useMobileWaitingAgentMailArrivalAnnouncement } from '../../transcript/agent-messages/use-mobile-waiting-agent-mail-arrival-announcement'
import type { MobileQueuedMessageInlineEditor } from './mobile-queued-message-edit-draft'
import { clearAllTakes } from '#shared/native-chat/input/queued-messages/queued-message-edit'
import {
  createQueueBatchCardSource,
  type QueueBatchControl
} from '#shared/agent-session/view/structured-agent-session-queue-batch'

const CLEAR_DELETE_CONCURRENCY = 8

// Notify only after copying into the composer, before Delete leaves.
export type MobileQueuedMessageEdit = (messageId: string, onCopied?: () => void) => Promise<boolean>

export type MobileStructuredQueuedMessageControls = {
  /** Every message the host holds, other agents' waiting mail included, in queue order, then this
   *  phone's own on their way there. */
  cards: MobileQueuedMessageCard[]
  send: (messageId: string) => Promise<boolean>
  sendAll?: QueueBatchControl
  delete: (messageId: string) => Promise<boolean>
  clear: (messageIds: string[]) => Promise<boolean>
  /** What Delete all deletes and holds: every message the host holds, except other agents' mail. */
  clearIds: readonly string[]
  edit?: MobileQueuedMessageEdit
  editor?: MobileQueuedMessageInlineEditor
  move?: (move: DragReorderMove) => Promise<boolean>
  pause: AgentSessionQueuePause | null
  resume: () => Promise<boolean>
  sessionKey: string
  /** The host still holds this message, also one of Orca's that shows no card. */
  holds: (messageId: string) => boolean
}

const NO_ROWS: readonly NativeChatMessage[] = []

export function useMobileStructuredQueuedMessageControls(args: {
  commandStop?: CommandStopSource
  sessionKey: string
  sessionId: string | null
  client: RpcClient | null
  chatActive: boolean
  enabled: boolean
  editCapable: boolean | null
  imagesCapable?: boolean
  skillsCapable?: boolean
  deleteFingerprintCapable?: boolean
  composerScopeKey?: string | null
  reorderCapable?: boolean
  chatAgent?: string
  nextWhileMonitoring?: string | null
  agentName?: string
  journalItems?: readonly AgentJournalRenderItem[]
  /** The chat draws a loaded transcript, so newly arriving agent mail is announced. */
  transcriptShown: boolean
  /** The queue is the host's current one, not a saved or reloading copy. */
  queueCurrent: boolean
  batchCapable?: boolean
  batchLiveCapable?: boolean
  /** A turn runs or the queue holds a next card. */
  batchWorking?: boolean
  batchTurn?: MobileQueuedBatchTurn
  batchPromptOpen?: boolean
  batchStopping?: boolean
  queuedMessages: readonly AgentSessionQueuedMessage[] | null
  /** This phone's sends on their way to the queue. */
  queueing?: readonly MobileQueueingSend[]
  queuePause: AgentSessionQueuePause | null
  submissions: readonly AgentJournalSubmission[]
  fence: number | null
  agentWorking?: boolean
  mutate: MobileStructuredAgentMutate
  // Without a live composer or a successful copy, Edit must refuse.
  appendComposerText: ((text: string) => boolean) | undefined
  onQueuedEditNotice?: (message: string) => void
  onSendError: (message: string) => void
  onActionResolved?: () => void
}): MobileStructuredQueuedMessageControls {
  const t = useMobileTranslation()
  const { appendComposerText, mutate, onActionResolved, onSendError } = args
  const { agentWorking = false, queuePause, sessionKey, submissions } = args
  const queueSource = useMemo(() => createQueueBatchCardSource(), [])
  const queuedMessages = queueSource(args.queuedMessages)
  const queuePaused = queuePause !== null
  const { messages: orderedMessages, move } = useMobileQueuedMessageComposerActions({
    ...args,
    messages: queuedMessages,
    reorderCapable: args.reorderCapable === true
  })
  // Only a returned card's caption reads the transcript; unchanged failures keep the cards.
  const failureFacts = useMemo(() => createStatedFailureFacts(), [])
  const returned = queuedMessages?.some((draft) => draft.state === 'returned')
  const failureItems = returned ? args.journalItems : undefined
  const statedFailures = useMemo(() => failureFacts(failureItems), [failureFacts, failureItems])
  const hostUpdate = useHostUpdateToast().message
  const agentLabel = useMobileTuiAgentLabels()
  const { chatAgent, nextWhileMonitoring, queueing } = args
  const queueFacts = useMemo(
    () => ({ agentWorking, chatAgent, nextWhileMonitoring, queuePaused, agentLabel }),
    [agentWorking, chatAgent, nextWhileMonitoring, queuePaused, agentLabel]
  )
  const allCards = useMemo(() => {
    const visibleCards = mobileQueuedMessageCards(queuedMessages, submissions, t, {
      ...queueFacts,
      agentName: args.agentName,
      statedFailures,
      hostUpdate
    })
    // Preview changes display order; published membership and current handoff visibility stay intact.
    const visibleById = new Map(visibleCards.map((card) => [card.messageId, card]))
    return (orderedMessages ?? []).flatMap((message) => {
      const card = visibleById.get(message.messageId)
      if (!card) {
        return []
      }
      return message.limitHeld ? { ...card, limitHeld: true as const } : card
    })
  }, [
    args.agentName,
    statedFailures,
    hostUpdate,
    orderedMessages,
    queueFacts,
    queuedMessages,
    submissions,
    t
  ])
  const heldCards = useQueuedCommandStop(args, allCards)
  const cards = useMemo(
    () =>
      queueing?.length
        ? [
            ...heldCards,
            ...mobileSendingQueuedMessageCards(queueing, queuedMessages, submissions, t, queueFacts)
          ]
        : heldCards,
    [heldCards, queueFacts, queuedMessages, queueing, submissions, t]
  )
  const resolved = useCallback(
    (accepted: boolean): boolean => {
      if (accepted) {
        onActionResolved?.()
      }
      return accepted
    },
    [onActionResolved]
  )
  const deleteQueued = useCallback(
    async (messageId: string, copied: boolean): Promise<boolean> => {
      const result = await mutate(
        'agentSession.queuedMessageDelete',
        'agentSession.queuedMessageDelete',
        { messageId }
      )
      if (result.status !== 'accepted') {
        return false
      }
      if (!result.value.deleted && result.value.disposition === 'dispatched') {
        // Delete can race dispatch; after Edit’s copy, disclose that it sent so the copy is not resent.
        onSendError(queuedAlreadySentMessage(copied))
        return false
      }
      return resolved(true)
    },
    [mutate, onSendError, resolved]
  )
  const deleteDraft = useCallback(
    (messageId: string) => deleteQueued(messageId, false),
    [deleteQueued]
  )
  const { begin: beginInlineEdit, editor } = useMobileStructuredQueuedEdit({
    ...args,
    enabled: args.enabled && args.editCapable === true,
    messages: queuedMessages,
    cards: allCards,
    remove: deleteDraft
  })
  // Agent mail waits in the queue card with the person's own messages; only its arrival is read
  // out here, as the screen reader would otherwise miss a card that appears off focus.
  const agentMailRowsOf = useMemo(() => createWaitingAgentMailRows(), [])
  const waitingAgentMail = useMemo(
    () => (args.transcriptShown ? agentMailRowsOf(queuedMessages, submissions) : NO_ROWS),
    [agentMailRowsOf, args.transcriptShown, queuedMessages, submissions]
  )
  useMobileWaitingAgentMailArrivalAnnouncement(waitingAgentMail, {
    key: args.sessionKey,
    listening:
      args.chatActive && args.transcriptShown && args.queueCurrent && queuedMessages !== null
  })
  const send = useCallback(
    async (messageId: string): Promise<boolean> =>
      resolved(
        (
          await mutate('agentSession.queuedMessageSend', 'agentSession.queuedMessageSend', {
            messageId,
            ...(queuedMessages?.find((card) => card.messageId === messageId)?.retry && {
              retry: true as const
            })
          })
        ).status === 'accepted'
      ),
    [mutate, queuedMessages, resolved]
  )
  const sendAll = useMobileQueuedBatch(args, {
    cards: allCards,
    current: args.queueCurrent && args.enabled && orderedMessages === queuedMessages,
    editing: editor !== undefined,
    resolved
  })
  const clear = useCallback(
    async (messageIds: string[]): Promise<boolean> => {
      if (messageIds.length === 0) {
        return false
      }
      const results = await mapSettledWithConcurrency(
        messageIds,
        CLEAR_DELETE_CONCURRENCY,
        (messageId) =>
          mutate('agentSession.queuedMessageDelete', 'agentSession.queuedMessageDelete', {
            messageId
          })
      )
      const dispatched = results.some(
        (result) =>
          result.status === 'fulfilled' &&
          result.value.status === 'accepted' &&
          !result.value.value.deleted &&
          result.value.value.disposition === 'dispatched'
      )
      if (dispatched) {
        onSendError(queuedAlreadySentMessage(false))
      }
      return resolved(
        !dispatched &&
          results.every(
            (result) => result.status === 'fulfilled' && result.value.status === 'accepted'
          )
      )
    },
    [mutate, onSendError, resolved]
  )
  const edit = useCallback<MobileQueuedMessageEdit>(
    async (messageId, onCopied) => {
      if (args.editCapable) {
        if (!args.enabled) {
          onSendError(translate('chat.queuedMessages.reconnectToEdit', 'Reconnect to edit.'))
          return false
        }
        return beginInlineEdit(messageId)
      }
      const card = allCards.find((candidate) => candidate.messageId === messageId)
      // Copy before Delete so refusal or lost reply cannot lose text; failed deletion leaves both copies visible.
      // Never delete without a copy, and never turn a command or a run into the owner's draft.
      if (!card || card.notEditable || !appendComposerText?.(card.text)) {
        return false
      }
      onCopied?.()
      return deleteQueued(messageId, true)
    },
    [
      appendComposerText,
      args.editCapable,
      args.enabled,
      beginInlineEdit,
      allCards,
      deleteQueued,
      onSendError
    ]
  )
  const resume = useCallback(
    async (): Promise<boolean> =>
      resolved(
        (await mutate('agentSession.queuedMessagesResume', 'agentSession.queuedMessagesResume', {}))
          .status === 'accepted'
      ),
    [mutate, resolved]
  )
  const heldIds = useMemo(
    () => heldQueuedMessageIds(allCards, queuedMessages, submissions),
    [allCards, queuedMessages, submissions]
  )
  const holds = useCallback((messageId: string): boolean => heldIds.has(messageId), [heldIds])
  const clearIds = useMemo(
    () => allCards.filter(clearAllTakes).map((card) => card.messageId),
    [allCards]
  )

  return {
    cards,
    send,
    sendAll,
    delete: deleteDraft,
    clear,
    clearIds,
    edit: args.editCapable === null ? undefined : edit,
    editor,
    move,
    pause: queuedMessagesQueuePause(allCards, queuePause),
    resume,
    sessionKey,
    holds
  }
}
