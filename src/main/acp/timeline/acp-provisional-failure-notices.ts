import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpDialect, AcpDialectNotification } from '../acp-dialects/acp-dialect'
import type { SessionNotification, SessionUpdate } from '../generated/acp-protocol.generated'

export type PendingAcpFailureNotice = {
  turn: string
  at: number
  standard: SessionNotification
  extension: Extract<AcpDialectNotification, { disposition: 'map' }>
  join: ProviderTimelineJoin
  lossTaken?: true
}

type PendingTurn = {
  entries: PendingAcpFailureNotice[]
  messages: Map<string, string | undefined>
}

function chunkMessageId(update: SessionUpdate | undefined): string | undefined {
  return (update?.sessionUpdate === 'agent_message_chunk' ||
    update?.sessionUpdate === 'agent_thought_chunk') &&
    update.messageId
    ? update.messageId
    : undefined
}

/** True only for new model output, never tool status updates, wakeups, or blank text chunks. */
function isModelOutputUpdate(update: SessionUpdate | undefined): boolean {
  if (!update) {
    return false
  }
  if (
    update.sessionUpdate === 'agent_message_chunk' ||
    update.sessionUpdate === 'agent_thought_chunk'
  ) {
    return update.content.type !== 'text' || update.content.text.trim().length > 0
  }
  return update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'plan'
}

/** Buffers reply-chunk failure notices until turn end so follow-up model output flushes them as text. */
export class AcpProvisionalFailureNotices {
  private readonly pending = new Map<string, PendingTurn>()
  private readonly openLines = new Set<string>()
  private readonly seenMessageIds = new Map<string, Set<string>>()

  constructor(private readonly dialect: AcpDialect) {}

  private continuesPendingMessage(turn: string, update: SessionUpdate | undefined): boolean {
    const messageId = chunkMessageId(update)
    return messageId !== undefined && this.pending.get(turn)?.messages.has(messageId) === true
  }

  private hold(
    turn: string,
    at: number,
    standard: SessionNotification,
    extension: Extract<AcpDialectNotification, { disposition: 'map' }>,
    join: ProviderTimelineJoin
  ): boolean {
    const messageId = chunkMessageId(standard.update)
    const queued = this.pending.get(turn)
    // A keyed chunk sharing a messageId with prior output or a held chunk belongs to a model stream.
    if (
      messageId !== undefined &&
      (this.seenMessageIds.get(turn)?.has(messageId) === true ||
        queued?.messages.has(messageId) === true)
    ) {
      return false
    }
    const text =
      standard.update.sessionUpdate === 'agent_message_chunk' &&
      standard.update.content.type === 'text'
        ? standard.update.content.text
        : undefined
    // Unframed inline chunks without leading or trailing newlines continue the open assistant line.
    if (
      text !== undefined &&
      this.openLines.has(turn) &&
      !text.startsWith('\n') &&
      !text.startsWith('\r\n') &&
      !text.endsWith('\n')
    ) {
      return false
    }
    const pending: PendingTurn = queued ?? {
      entries: [],
      messages: new Map<string, string | undefined>()
    }
    if (messageId !== undefined) {
      pending.messages.set(messageId, text)
    }
    pending.entries.push({ turn, at, standard, extension, join })
    this.pending.set(turn, pending)
    return true
  }

  repeats(turn: string, update: SessionUpdate | undefined): boolean {
    return (
      update?.sessionUpdate === 'agent_message_chunk' &&
      !!update.messageId &&
      update.content.type === 'text' &&
      this.pending.get(turn)?.messages.get(update.messageId) === update.content.text
    )
  }

  take(turn: string): PendingAcpFailureNotice[] {
    const entries = this.pending.get(turn)?.entries
    if (!entries) {
      return []
    }
    this.pending.delete(turn)
    return entries
  }

  /** False once later output turned the turn's notices into text. */
  holds = (turn: string): boolean => this.pending.has(turn)

  hasTakenLoss(turn: string): boolean {
    return this.pending.get(turn)?.entries.some((entry) => entry.lossTaken === true) === true
  }

  resolve(
    input: {
      turn: string | undefined
      at: number
      standard: SessionNotification | undefined
      update: SessionUpdate | undefined
      extension: AcpDialectNotification | undefined
      join: ProviderTimelineJoin
    },
    emit: (entry: PendingAcpFailureNotice) => ProviderTimelineEvent[],
    commit: (turn: string) => ProviderTimelineEvent[]
  ): { handled: boolean; held?: true; events: ProviderTimelineEvent[] } {
    const { turn, at, standard, update, extension, join } = input
    if (
      turn !== undefined &&
      extension?.disposition === 'map' &&
      extension.failure &&
      extension.provisionalFailure &&
      standard
    ) {
      if (this.hold(turn, at, standard, extension, join)) {
        return { handled: true, held: true, events: [] }
      }
      return {
        handled: true,
        events: [...this.take(turn).flatMap(emit), ...emit({ turn, at, standard, extension, join })]
      }
    }
    if (turn === undefined || !this.pending.has(turn)) {
      return { handled: false, events: [] }
    }
    if (isModelOutputUpdate(update) || this.continuesPendingMessage(turn, update)) {
      return { handled: false, events: this.take(turn).flatMap(emit) }
    }
    if (extension?.disposition === 'map' && (extension.failure || extension.failureDetail)) {
      return { handled: false, events: commit(turn) }
    }
    return { handled: false, events: [] }
  }

  observeEmitted(turn: string | undefined, update: SessionUpdate, emittedText: boolean): void {
    if (turn === undefined) {
      return
    }
    const messageId = chunkMessageId(update)
    if (messageId !== undefined) {
      let seen = this.seenMessageIds.get(turn)
      if (!seen) {
        seen = new Set()
        this.seenMessageIds.set(turn, seen)
      }
      seen.add(messageId)
    }
    if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
      if (emittedText && update.content.text.length > 0) {
        if (update.content.text.endsWith('\n')) {
          this.openLines.delete(turn)
        } else {
          this.openLines.add(turn)
        }
      }
      return
    }
    if (
      update.sessionUpdate === 'usage_update' ||
      update.sessionUpdate === 'tool_call' ||
      update.sessionUpdate === 'tool_call_update' ||
      update.sessionUpdate === 'agent_thought_chunk' ||
      update.sessionUpdate === 'plan' ||
      update.sessionUpdate === 'user_message_chunk'
    ) {
      this.openLines.delete(turn)
    }
  }

  takeSessionLoss(turn: string | undefined): Error | undefined {
    const entries = turn !== undefined ? this.pending.get(turn)?.entries : undefined
    if (!entries) {
      return undefined
    }
    let lost: Error | undefined
    for (const entry of entries) {
      if (entry.lossTaken) {
        continue
      }
      const notice = entry.extension.failure?.failureFrame ?? entry.extension.failure?.failureDetail
      if (notice && this.dialect.sessionLostNotice?.(notice)) {
        entry.lossTaken = true
        lost = new Error(notice)
      }
    }
    return lost
  }

  clearTurn(turn: string): void {
    this.pending.delete(turn)
    this.openLines.delete(turn)
    this.seenMessageIds.delete(turn)
  }

  dispose(): void {
    this.pending.clear()
    this.openLines.clear()
    this.seenMessageIds.clear()
  }
}
