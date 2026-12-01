import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { estimateStructuredAgentSessionItemBytes } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'
import type { ClaudeMessageEnvelope } from './claude-structured-item-translation'

type Response = {
  messageId: string
  identity: AgentJournalItemIdentity | null
  bytes: number
  usage: ClaudeMessageEnvelope['usage']
}

const MAX_USAGE_SCOPES = 256

/** Each provider response owns one charge, even when its text and final usage arrive separately. */
export class ClaudeMessageTokenUsage {
  private readonly responses = new Map<string, Response>()

  constructor(private readonly sink: StructuredAgentSessionEventSink) {}

  observe(
    envelope: ClaudeMessageEnvelope,
    identity: AgentJournalItemIdentity,
    body: AgentJournalMessageItem | null
  ): void {
    if (envelope.role !== 'assistant' || !envelope.messageId) {
      return
    }
    const key = JSON.stringify([envelope.sessionId, envelope.parentToolUseId])
    let response = this.responses.get(key)
    if (response?.messageId !== envelope.messageId) {
      // At the bound, leave new scopes unknown rather than forget an existing charge owner.
      if (!response && this.responses.size >= MAX_USAGE_SCOPES) {
        return
      }
      response = { messageId: envelope.messageId, identity: null, bytes: 0, usage: undefined }
      this.responses.set(key, response)
    }
    if (envelope.usage) {
      response.usage = envelope.usage
    }
    if (body) {
      response.identity ??= identity
      if (agentJournalItemKey(response.identity) === agentJournalItemKey(identity)) {
        response.bytes = estimateStructuredAgentSessionItemBytes(identity, body)
      }
    }
    this.write(response)
  }

  move(
    envelope: ClaudeMessageEnvelope,
    from: AgentJournalItemIdentity,
    to: AgentJournalItemIdentity,
    body: AgentJournalMessageItem
  ): void {
    const response = this.responses.get(
      JSON.stringify([envelope.sessionId, envelope.parentToolUseId])
    )
    if (
      response?.messageId === envelope.messageId &&
      response.identity &&
      agentJournalItemKey(response.identity) === agentJournalItemKey(from)
    ) {
      response.identity = to
      response.bytes = estimateStructuredAgentSessionItemBytes(to, body)
      this.write(response)
    }
  }

  clear(): void {
    this.responses.clear()
  }

  private write(response: Response): void {
    if (!response.identity || !response.usage) {
      return
    }
    const revise = this.sink.tryReviseResolvedItemAndPublish ?? this.sink.tryReviseResolvedItem
    const admission = revise?.(
      response.bytes + Buffer.byteLength(JSON.stringify(response.usage), 'utf8') + 512,
      { kind: 'message-usage', identity: response.identity, usage: response.usage },
      { lifecycle: true, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    if (admission?.accepted && !this.sink.tryReviseResolvedItemAndPublish) {
      this.sink.publish({ lifecycle: true })
    }
  }
}
