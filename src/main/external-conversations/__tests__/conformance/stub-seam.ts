// Shared stub ExternalConversationSeam for desktop connector conformance drivers.
import type { JournalConnectorReplyRow } from '../../../../shared/agent-session/journal/journal-connector-reply'
import type {
  ConnectorAnswer,
  ConnectorFailure,
  ConnectorPrompt
} from '../../../../shared/connectors/connector-cloud-contract'
import type { ConnectorSource } from '../../../../shared/connectors/external-conversation-link'
import type { ConnectorReplyJournal } from '../../../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot,
  ConversationWatchListener
} from '../../external-conversation-events'
import type { ExternalConversationHost } from '../../external-conversation-host'
import type { ExternalConversationSeam } from '../../external-conversation-seam'
import type {
  ConnectorMessage,
  ConnectorStartInput,
  ConversationKey,
  Delivery
} from '../../external-conversation-types'
import { LocalTurnReplyQueue } from '../../local-turn-reply-queue'
import type { RecordedSeamAnswer, RecordedSeamCancel, RecordedSeamMessage } from './contract'
import { createStubJournal } from './stub-journal'

export type StubSeamController = {
  readonly seam: ExternalConversationSeam
  readonly journal: ConnectorReplyJournal
  readonly messages: RecordedSeamMessage[]
  readonly answers: RecordedSeamAnswer[]
  readonly cancels: RecordedSeamCancel[]
  readonly rows: JournalConnectorReplyRow[]
  hasAgentReply(): boolean
  emit(event: ConversationEvent): void
  emitSnapshot(): void
  registerPrompt(externalId: string, prompt: ConnectorPrompt): void
  markPromptAnsweredInOrca(externalId: string, promptId: string, answeredWith: string): void
  refusePromptAnswer(promptId: string, once?: boolean): void
  setTurnRunning(externalId: string, turnId: number | null): void
  fillAnswer(input: {
    source: ConnectorSource
    account: string
    externalId: string
    deliveryId?: string
    outcome: 'answered' | 'failed' | 'no_answer'
    prose?: string
    failure?: ConnectorFailure
    failJournalSentOnce?: boolean
  }): void
  failNextJournalEnqueue(): void
  enqueueOfflineReport(input: {
    source: ConnectorSource
    account: string
    externalId: string
    replyId: string
    text: string
    turnId: number
  }): void
  clearOwedDeliveries(account: string): void
  flushLocalTurnReplies(): Promise<void>
  dispose(): void
}

export function createStubSeam(
  source: ConnectorSource,
  now: () => number,
  options?: { onRepliesSaved?: () => void }
): StubSeamController {
  const abort = new AbortController()
  const listeners = new Set<ConversationWatchListener>()
  const linked = new Map<string, { sessionId: string; worktreeId: string }>()
  const receipts = new Set<string>()
  const activeTurnByExternalId = new Map<string, number>()
  const pendingPromptByExternalId = new Map<string, ConnectorPrompt>()
  const refusedPrompts = new Set<string>()
  const refusedOncePrompts = new Set<string>()
  const messages: RecordedSeamMessage[] = []
  const answers: RecordedSeamAnswer[] = []
  const cancels: RecordedSeamCancel[] = []
  let agentReplyOccurred = false
  const journalCtrl = createStubJournal(now, () => {
    agentReplyOccurred = true
  })
  const localTurnReplies = new LocalTurnReplyQueue({
    journal: () => journalCtrl.journal,
    onSaved: options?.onRepliesSaved
  })

  const emit = (event: ConversationEvent): void => {
    if (event.kind === 'turn-ended' && event.lastAssistantMessage?.trim()) {
      agentReplyOccurred = true
    }
    const delivered =
      event.kind === 'turn-ended' && localTurnReplies.enqueue(event)
        ? { ...event, stateOnly: true as const }
        : event
    for (const listener of listeners) {
      listener(delivered)
    }
  }

  const emitSnapshot = (): void => {
    const snapshot: ConversationSnapshot = {
      kind: 'snapshot',
      conversations: [...linked.entries()].map(([externalId, chat]) => ({
        conversation: { source, externalId },
        worktreeId: chat.worktreeId,
        paneKey: `pane:${chat.sessionId}`,
        agent: 'claude',
        working: activeTurnByExternalId.has(externalId),
        prompt: pendingPromptByExternalId.get(externalId) ?? null,
        turnId: activeTurnByExternalId.get(externalId) ?? null,
        activeAt: now()
      }))
    }
    for (const listener of listeners) {
      listener(snapshot)
    }
  }

  const extractTeammateTexts = (input: { asker?: ConnectorMessage['asker'] }): string[] =>
    (input.asker?.context ?? []).flatMap((item) => ('text' in item ? [item.text] : []))

  const seamObject = {
    signal: abort.signal,
    receipts: {
      known: (key: ConversationKey, deliveryId: string) =>
        receipts.has(`${key.source}:${key.externalId}:${deliveryId}`)
    },
    watch: (_host: ExternalConversationHost, listener: ConversationWatchListener) => {
      listeners.add(listener)
      void localTurnReplies.flush()
      return () => {
        listeners.delete(listener)
      }
    },
    linkedChat: (key: ConversationKey) => {
      const chat = linked.get(key.externalId)
      return chat ? { sessionId: chat.sessionId, worktreeId: chat.worktreeId } : null
    },
    start: async (
      _host: ExternalConversationHost,
      key: ConversationKey,
      deliveryId: string,
      input: ConnectorStartInput
    ) => {
      const sessionId = linked.get(key.externalId)?.sessionId ?? `sess_${linked.size + 1}`
      linked.set(key.externalId, { sessionId, worktreeId: 'ws-conformance' })
      receipts.add(`${key.source}:${key.externalId}:${deliveryId}`)
      const inTurn = activeTurnByExternalId.has(key.externalId)
      messages.push({
        externalId: key.externalId,
        deliveryId,
        text: input.prompt,
        role: input.asker?.role,
        images: [...(input.images ?? [])],
        teammateContext: extractTeammateTexts(input),
        inTurn
      })
      journalCtrl.recordUnfilledRow(key, deliveryId, input.reply?.account, sessionId)
      const initial: Delivery = inTurn
        ? { outcome: 'accepted', inTurn: true }
        : { outcome: 'accepted' }
      return { conversation: key, initial }
    },
    send: async (
      _host: ExternalConversationHost,
      key: ConversationKey,
      deliveryId: string,
      msg: ConnectorMessage
    ): Promise<Delivery> => {
      const chat = linked.get(key.externalId)
      if (!chat) {
        throw new Error('external_conversation_not_found')
      }
      receipts.add(`${key.source}:${key.externalId}:${deliveryId}`)
      const inTurn = activeTurnByExternalId.has(key.externalId)
      messages.push({
        externalId: key.externalId,
        deliveryId,
        text: msg.text,
        role: msg.asker?.role,
        images: [...(msg.images ?? [])],
        teammateContext: extractTeammateTexts(msg),
        inTurn
      })
      journalCtrl.recordUnfilledRow(key, deliveryId, msg.reply?.account, chat.sessionId)
      return inTurn ? { outcome: 'accepted', inTurn: true } : { outcome: 'accepted' }
    },
    answer: async (
      _host: ExternalConversationHost,
      key: ConversationKey,
      promptId: string,
      answer: string | ConnectorAnswer
    ): Promise<Delivery> => {
      if (refusedOncePrompts.has(promptId)) {
        refusedOncePrompts.delete(promptId)
        return { outcome: 'refused', reason: 'prompt_not_pending' }
      }
      if (refusedPrompts.has(promptId)) {
        return { outcome: 'refused', reason: 'prompt_not_pending' }
      }
      const optionId = typeof answer === 'string' ? answer : (answer.optionId ?? '')
      answers.push({ externalId: key.externalId, promptId, optionId })
      if (pendingPromptByExternalId.get(key.externalId)?.promptId === promptId) {
        pendingPromptByExternalId.delete(key.externalId)
      }
      return { outcome: 'accepted' }
    },
    cancel: async (
      _host: ExternalConversationHost,
      key: ConversationKey,
      deliveryId: string,
      turnId?: number
    ): Promise<Delivery> => {
      cancels.push({ externalId: key.externalId, deliveryId, turnId })
      activeTurnByExternalId.delete(key.externalId)
      return { outcome: 'accepted' }
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub seam implements every method desktop connector bridges invoke.
  const seam = seamObject as unknown as ExternalConversationSeam

  return {
    seam,
    journal: journalCtrl.journal,
    messages,
    answers,
    cancels,
    rows: journalCtrl.rows,
    hasAgentReply: () => agentReplyOccurred,
    emit,
    emitSnapshot,
    registerPrompt(externalId, prompt) {
      pendingPromptByExternalId.set(externalId, prompt)
    },
    markPromptAnsweredInOrca(externalId, promptId, answeredWith) {
      if (pendingPromptByExternalId.get(externalId)?.promptId === promptId) {
        pendingPromptByExternalId.delete(externalId)
      }
      const chat = linked.get(externalId)
      emit({
        kind: 'prompt',
        conversation: { source, externalId },
        worktreeId: chat?.worktreeId ?? 'ws-conformance',
        paneKey: `pane:${chat?.sessionId ?? 'sess_1'}`,
        prompt: { kind: 'approval', promptId, tool: 'Bash', options: [], raisedBy: 'conversation' },
        answered: true,
        answeredWith
      })
    },
    refusePromptAnswer(promptId, once = false) {
      if (once) {
        refusedOncePrompts.add(promptId)
      } else {
        refusedPrompts.add(promptId)
      }
    },
    setTurnRunning(externalId, turnId) {
      if (turnId === null) {
        activeTurnByExternalId.delete(externalId)
      } else {
        activeTurnByExternalId.set(externalId, turnId)
      }
    },
    fillAnswer(input) {
      journalCtrl.fillAnswer({
        ...input,
        sessionId: linked.get(input.externalId)?.sessionId ?? 'sess_1'
      })
    },
    failNextJournalEnqueue: () => journalCtrl.failNextEnqueue(),
    enqueueOfflineReport(input) {
      journalCtrl.enqueueOfflineReport({
        ...input,
        sessionId: linked.get(input.externalId)?.sessionId ?? 'sess_1'
      })
    },
    clearOwedDeliveries: (account) => journalCtrl.clearOwedDeliveries(account),
    flushLocalTurnReplies: () => localTurnReplies.flush(),
    dispose: () => localTurnReplies.dispose()
  }
}
