import type { ChatAttachmentSpan } from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import type { AgentJournalCursor } from '../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalSkillRef,
  AgentJournalSubmission
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionWriteFailure } from '../../../../../../shared/agent-session/failures/agent-session-write-failure'
import type { StructuredAgentSessionFirstMessage } from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { createStructuredAgentSessionOperationId } from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  structuredAgentSessionSendBody,
  type StructuredAgentSessionAttachment,
  type StructuredAgentSessionTargetSelection
} from '../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  installStructuredAgentSessionSendTeardown,
  type StructuredAgentSessionSendOutcome,
  type StructuredAgentSessionSendSettlement,
  type StructuredAgentSessionSent
} from './structured-agent-session-send-runtime'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import {
  findStructuredAgentSessionPendingSend,
  getStructuredAgentSessionPendingSends,
  publishStructuredAgentSessionSends,
  structuredAgentSessionSendsHeld,
  updateStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import { markOrcaOpenedChatUsed } from '@/store/native-chat/orca-opened-chats'

export type StructuredAgentSessionAttachmentPreparationControls = {
  onProgress?: () => void
  signal?: AbortSignal
}

export type StructuredAgentSessionAttachmentPreparation = {
  committedAudio?: (
    sessionId: string
  ) => Pick<PreparedMessage, 'text' | 'audioRefs' | 'pickedAudio'> | undefined
  pickedAudio?: readonly ChatAttachmentSpan[]
  restoredAudio?: readonly ChatAttachmentSpan[]
  (
    input: { text: string; attachments?: readonly StructuredAgentSessionAttachment[] },
    isCurrent: () => boolean,
    controls?: StructuredAgentSessionAttachmentPreparationControls
  ): Promise<{
    text: string
    attachments?: readonly StructuredAgentSessionAttachment[]
    audioRefs?: readonly ChatAttachmentSpan[]
    pickedAudio?: readonly ChatAttachmentSpan[]
  }>
}

export type StructuredAgentSessionSendInput = {
  sessionId: string
  audioRefs?: readonly ChatAttachmentSpan[]
  pickedAudio?: readonly ChatAttachmentSpan[]
  prepareAttachments?: StructuredAgentSessionAttachmentPreparation
  text: string
  attachments?: readonly StructuredAgentSessionAttachment[]
  /** Asks the host to hold it as a card while the agent works; decided once, at the send. */
  delivery?: 'queue-if-active'
  /** The composer's model and effort for the turn it starts, read once at the send. */
  selection?: Readonly<Record<string, string>>
  options?: Readonly<Record<string, string>>
  optionsAgent?: string
  targetSelection?: StructuredAgentSessionTargetSelection
  /** The caller keeps the text if it comes back, instead of the chat's composer. */
  callerKeepsText?: true
  usageLimitContinuationOfTurnItemId?: string
  /** Skills picked from the menu, by file; only to a host that takes them. */
  skills?: readonly AgentJournalSkillRef[]
  /** Made while the chat read Stopping: drawn after that turn until the host records it. */
  sentWhileStopping?: true
  onCreated?: (clientMessageId: string) => void
  /** Read when the message comes back to the chat's composer: the reply custody its send took the
   *  reply under, or null if it took none. Its reply strip returns only while nothing has decided
   *  the chat's reply since; otherwise the words keep their quote. */
  replyCustody?: () => number | null
  /** Initial upload wait state when the send queues behind staged uploads. */
  uploadState?: 'uploading' | 'failed'
  now?: number
}

export type StructuredAgentSessionSendRequest = Pick<
  StructuredAgentSessionSendInput,
  | 'callerKeepsText'
  | 'usageLimitContinuationOfTurnItemId'
  | 'skills'
  | 'onCreated'
  | 'prepareAttachments'
  | 'replyCustody'
  | 'targetSelection'
> & {
  onSettled?: (outcome: StructuredAgentSessionSendOutcome) => void
  /** Do the other thing than the follow-up setting: Cmd/Ctrl+Enter, or the phone's hold menu. */
  alternate?: true
}

type PreparedMessage = Pick<
  StructuredAgentSessionSendInput,
  'text' | 'attachments' | 'skills' | 'audioRefs' | 'pickedAudio'
>

export type StructuredAgentSessionReservedSend = {
  clientMessageId: string
  fail: (notice: string) => void
  outcome: Promise<StructuredAgentSessionSendOutcome>
  settlement: Promise<StructuredAgentSessionSendSettlement>
  /** Older creates wait for acquisition; their send budget still begins at send. */
  legacy: () => void
  active: () => boolean
  prepare: (input: PreparedMessage) => boolean
  /** Sends it once ready; null when the reservation was released or dropped meanwhile. */
  send: (
    target: RuntimeClientTarget,
    options?: Pick<StructuredAgentSessionSendInput, 'delivery'>
  ) => StructuredAgentSessionSent | null
  /** The same message, owned by create instead of a later send request. */
  create: (target: RuntimeClientTarget) => StructuredAgentSessionCreateSend | null
  release: () => void
}

export type StructuredAgentSessionCreateSend = StructuredAgentSessionSent & {
  message: StructuredAgentSessionFirstMessage
  issue: () => boolean
  settle: (
    result:
      | { kind: 'recorded'; submission: AgentJournalSubmission; cursor?: AgentJournalCursor }
      | { kind: 'refused'; failure?: AgentSessionWriteFailure }
      | { kind: 'unconfirmed' }
  ) => void
}

/** Reserve a send slot unless a session hold (such as /clear) blocks sends. */
export function takeStructuredAgentSessionSendSlot(
  input: StructuredAgentSessionSendInput,
  externallyReserved = false
): StructuredAgentSessionPendingSend | null {
  if (structuredAgentSessionSendsHeld(input.sessionId)) {
    return null
  }
  const attachments = input.attachments ?? []
  const entry: StructuredAgentSessionPendingSend = {
    clientMessageId: createStructuredAgentSessionOperationId(createBrowserUuid),
    sessionId: input.sessionId,
    body: structuredAgentSessionSendBody(
      input.text,
      attachments,
      input.skills,
      input.audioRefs ?? input.prepareAttachments?.restoredAudio
    ),
    pickedAudio: input.pickedAudio ?? input.prepareAttachments?.pickedAudio,
    previewUris: attachments.map((attachment) => attachment.previewUri),
    queuedAt: input.now ?? Date.now(),
    ...(input.delivery ? { delivery: input.delivery } : {}),
    ...(input.options ? { options: { ...input.options } } : {}),
    ...(input.selection !== undefined ? { selection: { ...input.selection } } : {}),
    ...(input.optionsAgent ? { optionsAgent: input.optionsAgent } : {}),
    ...(input.targetSelection ? { targetSelection: input.targetSelection } : {}),
    ...(input.usageLimitContinuationOfTurnItemId
      ? { usageLimitContinuationOfTurnItemId: input.usageLimitContinuationOfTurnItemId }
      : {}),
    ...(input.callerKeepsText ? { callerKeepsText: true as const } : {}),
    ...(input.replyCustody ? { replyCustody: input.replyCustody } : {}),
    ...(input.sentWhileStopping ? { sentWhileStopping: true as const } : {}),
    ...(attachments.some((attachment) => attachment.connectionId)
      ? { imageConnectionIds: attachments.map((attachment) => attachment.connectionId ?? null) }
      : {}),
    ...(input.uploadState ? { uploadState: input.uploadState } : {}),
    phase: 'sending',
    issued: false
  }
  if (input.uploadState !== undefined || (!externallyReserved && !input.callerKeepsText)) {
    entry.returnOnPageHide = true
    installStructuredAgentSessionSendTeardown()
  }
  markOrcaOpenedChatUsed(input.sessionId)
  publishStructuredAgentSessionSends(input.sessionId, {
    entries: [...getStructuredAgentSessionPendingSends(input.sessionId), entry],
    // The notice explains text given back to this chat's composer; only its own sends replace it.
    ...(input.callerKeepsText ? {} : { notice: null })
  })
  return entry
}

/** Update a held send slot's body and previews after staged attachment preparation. */
export function prepareStructuredAgentSessionSendSlot(
  current: StructuredAgentSessionPendingSend | undefined,
  { text, attachments = [], skills, audioRefs, pickedAudio }: PreparedMessage
): boolean {
  if (!current) {
    return false
  }
  updateStructuredAgentSessionPendingSend(current.sessionId, current.clientMessageId, {
    body: structuredAgentSessionSendBody(text, attachments, skills, audioRefs),
    pickedAudio,
    previewUris: attachments.map((image) => image.previewUri)
  })
  return true
}

/** Apply a late-resolved delivery mode to a held send slot before dispatching it. */
export function applyStructuredAgentSessionSendDelivery(
  current: StructuredAgentSessionPendingSend | undefined,
  options?: Pick<StructuredAgentSessionSendInput, 'delivery'>
): StructuredAgentSessionPendingSend | undefined {
  if (!current || !options || !('delivery' in options) || options.delivery === current.delivery) {
    return current
  }
  updateStructuredAgentSessionPendingSend(current.sessionId, current.clientMessageId, {
    delivery: options.delivery
  })
  return findStructuredAgentSessionPendingSend(current.sessionId, current.clientMessageId)
}
